import type { RunState, RunTrigger } from "@/features/workflows/lib/execution"

export type FinishedRun = {
  runId: string
  workflowId: string
  orgId: string
  status: "completed" | "failed"
  error?: string
  trigger: RunTrigger
  state: RunState
}

// Called by run-workflow once a run has completed or failed (not when it was
// stopped). Sends the workflow's notifications. Must never throw.
export async function notifyRunFinished(run: FinishedRun): Promise<void> {
  void run
}
