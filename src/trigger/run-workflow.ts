import type { Stagehand } from "@browserbasehq/stagehand"
import { logger, metadata, task } from "@trigger.dev/sdk"

import { estimateCostUsd } from "@/features/workflows/lib/costs"
import {
  getExecutionOrder,
  markStopped,
  resolveTemplate,
  type RunState,
  type RunWorkflowPayload,
  type TokenUsage,
} from "@/features/workflows/lib/execution"
import { findRunLoginId } from "@/features/logins/lib/logins"
import { getBrowserProvider, openBrowser } from "./browser"
import { executors, recoverPage } from "./executors"
import { notifyRunFinished } from "./notify"
import {
  maxAttempts,
  runWithRetries,
  StepInputError,
  stepTimeoutMs,
} from "./retry"
import {
  ensureRunRow,
  finishRunRow,
  saveScreenshot,
  setRunBrowser,
} from "./run-store"

// Steps whose failures are often caused by something covering the page.
const RECOVERABLE_STEPS = new Set(["act", "extract", "observe"])

const BROWSER_STEPS = new Set([
  "open-url",
  "act",
  "extract",
  "observe",
  "agent",
])

// Live runs in this worker, so onCancel can save what had happened so far.
type LiveRun = {
  state: RunState
  stagehand?: Stagehand
  browserStartedAt?: number
  // The step in progress and the token count when it began.
  current?: { nodeId: string; usageBefore?: TokenUsage }
}
const liveRuns = new Map<string, LiveRun>()

function model() {
  return process.env.STAGEHAND_MODEL ?? "google/gemini-3.1-flash-lite"
}

async function readUsage(stagehand: Stagehand): Promise<TokenUsage> {
  const metrics = await stagehand.metrics
  return {
    inputTokens: metrics.totalPromptTokens,
    outputTokens: metrics.totalCompletionTokens + metrics.totalReasoningTokens,
  }
}

// Totals the steps' token usage, browser time and estimated cost into state.
function totalUp(live: LiveRun) {
  const { state } = live
  const usage = Object.values(state.steps).reduce<TokenUsage>(
    (sum, step) => ({
      inputTokens: sum.inputTokens + (step.usage?.inputTokens ?? 0),
      outputTokens: sum.outputTokens + (step.usage?.outputTokens ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0 }
  )
  const browserSeconds = live.browserStartedAt
    ? Math.round((Date.now() - live.browserStartedAt) / 1000)
    : 0
  state.usage = usage
  state.browserSeconds = browserSeconds
  state.costUsd = estimateCostUsd({
    model: model(),
    usage,
    browserSeconds,
    provider: state.browser?.provider ?? "local",
  })
}

// Round-trip through JSON: step outputs are typed loosely as unknown.
function publish(state: RunState) {
  metadata.set("run", JSON.parse(JSON.stringify(state)))
}

async function persist(
  runId: string,
  status: "completed" | "failed" | "stopped",
  state: RunState,
  error?: string
) {
  await finishRunRow(runId, status, state, error).catch((err) =>
    logger.error("Could not save the run", { error: String(err) })
  )
}

export const runWorkflowTask = task({
  id: "run-workflow",
  maxDuration: 1800,
  // A browser run has side effects (clicks, emails), so don't replay it.
  retry: { maxAttempts: 1 },
  run: async (
    {
      workflowId,
      orgId,
      triggeredBy,
      trigger = "manual",
      inputs = {},
      limits,
      graph,
    }: RunWorkflowPayload,
    { ctx }
  ) => {
    const runId = ctx.run.id
    const order = getExecutionOrder(graph)
    const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))
    const provider = getBrowserProvider()

    const live: LiveRun = {
      state: {
        order,
        steps: Object.fromEntries(
          order.map((id) => [id, { status: "pending" as const }])
        ),
        browser: { provider },
      },
    }
    const { state } = live
    liveRuns.set(runId, live)
    publish(state)

    await ensureRunRow({
      id: runId,
      workflowId,
      orgId,
      triggeredBy,
      trigger,
      inputs,
    }).catch((err) =>
      logger.error("Could not record the run", { error: String(err) })
    )

    logger.info("Running workflow", {
      workflowId,
      steps: order.length,
      provider,
      trigger,
    })

    // The browser session is created lazily so workflows without browser
    // steps (e.g. Start → Send Email) never open one. When the run has a Log
    // in step, the browser starts from the kept session of the first one, so
    // the site is still signed in from an earlier run.
    const getStagehand = async () => {
      if (!live.stagehand) {
        live.browserStartedAt = Date.now()
        const stagehand = await openBrowser({
          provider,
          orgId,
          loginId: findRunLoginId(graph.nodes, order),
          // Set before the browser has started, so onCancel can close it.
          onCreate: (created) => (live.stagehand = created),
        }).catch((error) => {
          // Let a retry of the step start a browser of its own.
          live.stagehand = undefined
          throw error
        })
        live.stagehand = stagehand
        state.browser = {
          provider,
          sessionId: stagehand.browserbaseSessionID,
        }
        publish(state)
        await setRunBrowser(runId, provider, state.browser.sessionId).catch(
          () => undefined
        )
        logger.info("Browser session started", {
          provider,
          sessionUrl: stagehand.browserbaseSessionURL,
        })
      }
      return live.stagehand
    }

    const outputsByTitle = new Map<string, Record<string, unknown>>()
    let failure: string | undefined
    // Steps executed so far, held to the plan's cap (limits.maxSteps).
    let executed = 0

    try {
      for (const id of order) {
        const node = nodesById.get(id)!
        const step = state.steps[id]

        if (failure) {
          step.status = "skipped"
          continue
        }

        const executor = executors[node.data.type]
        const startedAt = Date.now()
        const usageBefore = live.stagehand
          ? await readUsage(live.stagehand)
          : undefined
        step.status = "running"
        step.startedAt = new Date(startedAt).toISOString()
        live.current = { nodeId: id, usageBefore }
        publish(state)

        try {
          if (!executor)
            throw new StepInputError(`Unknown node type "${node.data.type}"`)
          executed += 1
          if (limits && executed > limits.maxSteps) {
            throw new StepInputError(
              `This run reached its limit of ${limits.maxSteps} steps`
            )
          }

          const values = Object.fromEntries(
            Object.entries(node.data.values ?? {}).map(([key, value]) => [
              key,
              resolveTemplate(value, outputsByTitle),
            ])
          )

          const type = node.data.type
          const timeoutMs = stepTimeoutMs(type)
          const output = await runWithRetries({
            attempts: maxAttempts(type),
            timeoutMs,
            label: node.data.title,
            // Only the first attempt replays the cache; a retry asks the AI.
            attempt: (number) =>
              executor({
                workflowId,
                orgId,
                nodeId: id,
                values,
                inputs,
                getStagehand,
                useCache: number === 1,
                timeoutMs,
                note: (details) => Object.assign(step, details),
              }),
            beforeRetry: async ({ failed, kind, failure, delayMs }) => {
              step.retries = [...(step.retries ?? []), failure]
              publish(state)
              logger.warn(`${node.data.title} failed, retrying`, {
                attempt: failed,
                kind,
                error: failure.error,
                waitMs: delayMs,
              })
              // Only look for a popup when the page may be the problem. A
              // rate limit or a busy AI provider isn't, and checking the page
              // would spend another AI request.
              if (
                live.stagehand &&
                (kind === "transient" || kind === "timeout") &&
                RECOVERABLE_STEPS.has(type)
              ) {
                await recoverPage(live.stagehand, values.instruction ?? "")
              }
            },
          })
          outputsByTitle.set(node.data.title, output)
          step.status = "success"
          step.output = output
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error)
          step.status = "failed"
          step.error = failure
          logger.error(`${node.data.title} failed`, { error: failure })
        } finally {
          step.durationMs = Date.now() - startedAt
        }

        if (live.stagehand && BROWSER_STEPS.has(node.data.type)) {
          await recordBrowserStep(live.stagehand, runId, id, usageBefore).then(
            ({ usage, hasScreenshot }) => {
              step.usage = usage
              step.hasScreenshot = hasScreenshot
            }
          )
        }
        totalUp(live)
        publish(state)
      }
    } finally {
      liveRuns.delete(runId)
      totalUp(live)
      publish(state)
      await live.stagehand?.close().catch(() => undefined)
    }

    await persist(runId, failure ? "failed" : "completed", state, failure)

    await notifyRunFinished({
      runId,
      workflowId,
      orgId,
      status: failure ? "failed" : "completed",
      error: failure,
      trigger,
      state,
    }).catch((err) =>
      logger.error("Could not send the run's notifications", {
        error: String(err),
      })
    )

    if (failure) {
      throw new Error(failure)
    }

    return { outputs: Object.fromEntries(outputsByTitle) }
  },
  onCancel: async ({ ctx }: { ctx: { run: { id: string } } }) => {
    const live = liveRuns.get(ctx.run.id)
    if (!live) return
    liveRuns.delete(ctx.run.id)

    // Count the tokens the interrupted step had already used.
    const current = live.current
    if (live.stagehand && current) {
      const after = await readUsage(live.stagehand).catch(() => undefined)
      const step = live.state.steps[current.nodeId]
      if (after && step) {
        step.usage = {
          inputTokens:
            after.inputTokens - (current.usageBefore?.inputTokens ?? 0),
          outputTokens:
            after.outputTokens - (current.usageBefore?.outputTokens ?? 0),
        }
      }
    }

    live.state = markStopped(live.state)
    totalUp(live)
    publish(live.state)
    await metadata.flush().catch(() => undefined)
    await persist(ctx.run.id, "stopped", live.state)
    await live.stagehand?.close().catch(() => undefined)
  },
})

// Token usage of a browser step and a screenshot of where it left the page.
// Neither may fail the run.
async function recordBrowserStep(
  stagehand: Stagehand,
  runId: string,
  nodeId: string,
  usageBefore: TokenUsage | undefined
) {
  let usage: TokenUsage | undefined
  try {
    const after = await readUsage(stagehand)
    usage = {
      inputTokens: after.inputTokens - (usageBefore?.inputTokens ?? 0),
      outputTokens: after.outputTokens - (usageBefore?.outputTokens ?? 0),
    }
  } catch {
    // Metrics are best effort.
  }

  let hasScreenshot = false
  try {
    const page = stagehand.context.activePage()
    if (page) {
      const jpeg = await page.screenshot({
        type: "jpeg",
        quality: 55,
        timeout: 5000,
      })
      await saveScreenshot(runId, nodeId, jpeg)
      hasScreenshot = true
    }
  } catch (error) {
    logger.warn("Could not save a screenshot", { error: String(error) })
  }

  return { usage, hasScreenshot }
}
