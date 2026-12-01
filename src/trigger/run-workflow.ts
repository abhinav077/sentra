import { Stagehand } from "@browserbasehq/stagehand"
import { logger, metadata, task } from "@trigger.dev/sdk"

import {
  getExecutionOrder,
  resolveTemplate,
  type RunState,
  type RunWorkflowPayload,
} from "@/features/workflows/lib/execution"
import { executors } from "./executors"

function createStagehand() {
  const apiKey = process.env.BROWSERBASE_API_KEY
  const projectId = process.env.BROWSERBASE_PROJECT_ID

  if (!apiKey || !projectId) {
    throw new Error(
      "BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID must be configured"
    )
  }

  return new Stagehand({
    env: "BROWSERBASE",
    apiKey,
    projectId,
    model: process.env.STAGEHAND_MODEL ?? "google/gemini-3-flash-preview",
    verbose: 1,
    // Stagehand's default logger (pino) starts a helper thread from a file
    // that doesn't exist inside the Trigger.dev bundle, crashing the run.
    // Send its logs to the Trigger.dev run log instead.
    disablePino: true,
    logger: (line) => {
      if (line.level === 0)
        logger.error(line.message, { category: line.category })
      else if (line.level === 1)
        logger.info(line.message, { category: line.category })
    },
  })
}

export const runWorkflowTask = task({
  id: "run-workflow",
  maxDuration: 1800,
  // A browser run has side effects (clicks, emails), so don't replay it.
  retry: { maxAttempts: 1 },
  run: async ({ workflowId, graph }: RunWorkflowPayload) => {
    const order = getExecutionOrder(graph)
    const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))

    const state: RunState = {
      order,
      steps: Object.fromEntries(
        order.map((id) => [id, { status: "pending" as const }])
      ),
    }
    // Round-trip through JSON: step outputs are typed loosely as unknown.
    const publish = () => metadata.set("run", JSON.parse(JSON.stringify(state)))
    publish()

    logger.info("Running workflow", { workflowId, steps: order.length })

    // The browser session is created lazily so workflows without browser
    // steps (e.g. Start → Send Email) never open one.
    let stagehand: Stagehand | undefined
    const getStagehand = async () => {
      if (!stagehand) {
        stagehand = createStagehand()
        await stagehand.init()
        logger.info("Browser session started", {
          sessionUrl: stagehand.browserbaseSessionURL,
        })
      }
      return stagehand
    }

    const outputsByTitle = new Map<string, Record<string, unknown>>()
    let failure: string | undefined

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
        step.status = "running"
        step.startedAt = new Date(startedAt).toISOString()
        publish()

        try {
          if (!executor)
            throw new Error(`Unknown node type "${node.data.type}"`)

          const values = Object.fromEntries(
            Object.entries(node.data.values ?? {}).map(([key, value]) => [
              key,
              resolveTemplate(value, outputsByTitle),
            ])
          )

          const output = await executor({ values, getStagehand })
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
          publish()
        }
      }
    } finally {
      publish()
      await stagehand?.close().catch(() => undefined)
    }

    if (failure) {
      throw new Error(failure)
    }

    return { outputs: Object.fromEntries(outputsByTitle) }
  },
})
