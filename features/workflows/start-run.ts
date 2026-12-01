import { tasks } from "@trigger.dev/sdk"

import { checkRunAllowed } from "@/features/billing/server"
import type { runWorkflowTask } from "@/src/trigger/run-workflow"
import { insertRun } from "./data"
import type { RunInputs, RunTrigger } from "./lib/execution"
import type { WorkflowGraph } from "./nodes/workflow-graph"

export type StartRunResult =
  | { ok: true; runId: string }
  // The org's plan doesn't allow this run; `message` says why.
  | { ok: false; message: string }

// The one place a run starts, whatever started it (the Run button, a
// schedule or a webhook), so every run is held to the org's plan limits and
// recorded the same way. Callers check the graph with validateWorkflow first.
//
// Imported by Next.js and by Trigger.dev tasks: keep it free of next/*, React
// and node-registry imports.
export async function startWorkflowRun(run: {
  workflowId: string
  orgId: string
  graph: WorkflowGraph
  trigger: RunTrigger
  // The user who pressed Run. Unset for schedules and webhooks.
  triggeredBy?: string
  inputs?: RunInputs
}): Promise<StartRunResult> {
  const { workflowId, orgId, graph, trigger, triggeredBy, inputs } = run

  const allowed = await checkRunAllowed({ orgId, graph })
  if (!allowed.ok) return { ok: false, message: allowed.message }

  const handle = await tasks.trigger<typeof runWorkflowTask>(
    "run-workflow",
    {
      workflowId,
      orgId,
      triggeredBy,
      trigger,
      inputs,
      limits: { maxSteps: allowed.limits.maxStepsPerRun },
      graph,
    },
    {
      tags: [`org:${orgId}`, `workflow:${workflowId}`, `trigger:${trigger}`],
      maxDuration: allowed.limits.maxRunSeconds,
    }
  )

  // The task inserts this row too, so a failure here isn't fatal.
  await insertRun({
    id: handle.id,
    workflowId,
    orgId,
    triggeredBy,
    trigger,
    inputs,
  }).catch(() => undefined)

  return { ok: true, runId: handle.id }
}
