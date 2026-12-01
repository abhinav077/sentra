import { logger, schedules, tags } from "@trigger.dev/sdk"
import { eq } from "drizzle-orm"

import {
  findRunInputs,
  resolveRunInputs,
} from "@/features/workflows/lib/run-inputs"
import { startWorkflowRun } from "@/features/workflows/start-run"
import {
  getWorkflowForSchedule,
  removeTriggerSchedule,
  scheduleProblem,
  type ScheduleApi,
} from "@/features/workflows/triggers"
import { db } from "@/lib/db"
import { workflowRuns, workflows } from "@/lib/db/schema"
import { notifyRunFinished } from "./notify"

// Runs workflows on their schedules. Every workflow with a schedule has one
// Trigger.dev schedule attached to this task (created in
// features/workflows/triggers.ts), with the workflow's ID as its externalId.
// When one fires, this task starts a run of that workflow as it was last
// saved; the run itself is the run-workflow task, as for any other run.
export const scheduledWorkflowTask = schedules.task({
  // Must match SCHEDULE_TASK_ID in features/workflows/lib/schedule.ts.
  id: "scheduled-workflow",
  maxDuration: 60,
  // A second try could start the workflow twice.
  retry: { maxAttempts: 1 },
  // A schedule that fired while the worker was down isn't worth catching up.
  ttl: "10m",
  run: async (payload, { ctx }) =>
    runScheduledWorkflow({
      workflowId: payload.externalId,
      scheduleId: payload.scheduleId,
      taskRunId: ctx.run.id,
    }),
})

// What the task does when a schedule fires. A plain function so it can be
// called directly in a test.
export async function runScheduledWorkflow(
  fired: {
    // The schedule's externalId.
    workflowId: string | undefined
    scheduleId: string
    // This task's own run, which stands in for a run that couldn't start.
    taskRunId: string
  },
  api: ScheduleApi = schedules
) {
  const workflow = fired.workflowId
    ? await getWorkflowForSchedule(fired.workflowId)
    : undefined

  // The workflow was deleted or its schedule switched off, and this schedule
  // outlived it: remove it so it stops firing.
  if (!workflow || !workflow.scheduleEnabled) {
    logger.warn("Removing a schedule without a workflow", fired)
    await removeTriggerSchedule(fired.scheduleId, api)
    if (workflow?.triggerScheduleId === fired.scheduleId) {
      await db
        .update(workflows)
        .set({ triggerScheduleId: null })
        .where(eq(workflows.id, workflow.id))
    }
    return { started: false as const, reason: "The schedule is off." }
  }

  // A run that can't start is still shown in the workflow's history (and
  // reported like any failed run), so a broken schedule doesn't go unseen.
  const fail = async (reason: string): Promise<never> => {
    const state = { order: [], steps: {} }
    await db
      .insert(workflowRuns)
      .values({
        id: fired.taskRunId,
        workflowId: workflow.id,
        orgId: workflow.orgId,
        trigger: "schedule",
        status: "failed",
        error: reason,
        state,
        finishedAt: new Date(),
      })
      .onConflictDoNothing()
      .catch((error) =>
        logger.error("Could not record the run", { error: String(error) })
      )
    // The editor follows runs with this tag live.
    await tags
      .add([`workflow:${workflow.id}`, "trigger:schedule"])
      .catch(() => undefined)
    await notifyRunFinished({
      runId: fired.taskRunId,
      workflowId: workflow.id,
      orgId: workflow.orgId,
      status: "failed",
      error: reason,
      trigger: "schedule",
      state,
    }).catch(() => undefined)
    throw new Error(reason)
  }

  const problem = scheduleProblem(workflow.graph)
  if (problem || !workflow.graph) {
    return fail(`The scheduled run didn't start. ${problem}`)
  }

  // Nobody is there to fill in inputs, so each one gets its default.
  const inputs = resolveRunInputs(findRunInputs(workflow.graph), undefined)
  let started
  try {
    started = await startWorkflowRun({
      workflowId: workflow.id,
      orgId: workflow.orgId,
      graph: workflow.graph,
      trigger: "schedule",
      inputs: inputs.ok ? inputs.inputs : {},
    })
  } catch (error) {
    logger.error("Could not start the scheduled run", { error: String(error) })
    return fail(
      "The scheduled run couldn't be started. It will be tried again at the next scheduled time."
    )
  }
  // The org's plan doesn't allow another run right now.
  if (!started.ok) {
    return fail(`The scheduled run didn't start. ${started.message}`)
  }

  logger.info("Started a scheduled run", {
    workflowId: workflow.id,
    runId: started.runId,
  })
  return { started: true as const, runId: started.runId }
}
