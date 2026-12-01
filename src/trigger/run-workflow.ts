import type { Stagehand } from "@browserbasehq/stagehand"
import { logger, metadata, task } from "@trigger.dev/sdk"

import { estimateCostUsd } from "@/features/workflows/lib/costs"
import {
  checkControlFlow,
  fitRunState,
  markStopped,
  planRun,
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
import { createRunState, walkGraph } from "./walk"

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
  // The step in progress, the token count when it began, and what the step
  // had already used in earlier passes of a loop.
  current?: { nodeId: string; usageBefore?: TokenUsage; carried?: TokenUsage }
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

function addUsage(a: TokenUsage | undefined, b: TokenUsage | undefined) {
  if (!a || !b) return a ?? b
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  }
}

// Run metadata is capped at 256KB and setting more throws, so what is
// published is shortened to stay well under it. The database row may hold
// more.
const MAX_METADATA_BYTES = 200_000
const MAX_SAVED_BYTES = 1_000_000

// Round-trip through JSON: step outputs are typed loosely as unknown.
function publish(state: RunState) {
  metadata.set(
    "run",
    JSON.parse(JSON.stringify(fitRunState(state, MAX_METADATA_BYTES)))
  )
}

async function persist(
  runId: string,
  status: "completed" | "failed" | "stopped",
  state: RunState,
  error?: string
) {
  await finishRunRow(
    runId,
    status,
    fitRunState(state, MAX_SAVED_BYTES),
    error
  ).catch((err) =>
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
    const plan = planRun(graph)
    const { order } = plan
    const provider = getBrowserProvider()

    const live: LiveRun = {
      state: { ...createRunState(plan), browser: { provider } },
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

    let outputsByTitle = new Map<string, Record<string, unknown>>()
    let failure: string | undefined

    try {
      // Callers validate the graph before starting a run; this is the last
      // check against a loop wired in a way the walk can't follow.
      const [problem] = checkControlFlow(graph)
      if (problem) throw new StepInputError(problem.message)

      // The walk decides which step runs next (conditions, loops) and counts
      // the steps against the plan's cap (limits.maxSteps).
      const walked = await walkGraph({
        graph,
        plan,
        state,
        limits,
        hooks: {
          publish: () => publish(state),

          started: async (node, step) => {
            // A step inside a loop adds each pass's tokens to the earlier ones.
            const carried = step.usage
            delete step.usage
            live.current = {
              nodeId: node.id,
              usageBefore: live.stagehand
                ? await readUsage(live.stagehand)
                : undefined,
              carried,
            }
          },

          execute: async (node, values, step) => {
            const id = node.id
            const type = node.data.type
            const executor = executors[type]
            if (!executor)
              throw new StepInputError(`Unknown node type "${type}"`)

            const timeoutMs = stepTimeoutMs(type)
            return runWithRetries({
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
                  saveScreenshot: async (jpeg) => {
                    await saveScreenshot(runId, id, jpeg)
                    step.hasScreenshot = true
                  },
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
                // rate limit or a busy AI provider isn't, and checking the
                // page would spend another AI request.
                if (
                  live.stagehand &&
                  (kind === "transient" || kind === "timeout") &&
                  RECOVERABLE_STEPS.has(type)
                ) {
                  await recoverPage(live.stagehand, values.instruction ?? "")
                }
              },
            })
          },

          finished: async (node, step) => {
            if (step.status === "failed") {
              logger.error(`${node.data.title} failed`, { error: step.error })
            }
            const current = live.current
            if (live.stagehand && BROWSER_STEPS.has(node.data.type)) {
              await recordBrowserStep(
                live.stagehand,
                runId,
                node.id,
                current?.usageBefore
              ).then(({ usage, hasScreenshot }) => {
                step.usage = usage
                step.hasScreenshot = hasScreenshot
              })
            }
            const usage = addUsage(current?.carried, step.usage)
            if (usage) step.usage = usage
            totalUp(live)
          },
        },
      })
      failure = walked.failure
      outputsByTitle = walked.outputs
    } catch (error) {
      // The graph itself can't be walked, so nothing ran.
      failure = error instanceof Error ? error.message : String(error)
      for (const step of Object.values(state.steps)) {
        if (step.status === "pending") step.status = "skipped"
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
        step.usage = addUsage(current.carried, {
          inputTokens:
            after.inputTokens - (current.usageBefore?.inputTokens ?? 0),
          outputTokens:
            after.outputTokens - (current.usageBefore?.outputTokens ?? 0),
        })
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
