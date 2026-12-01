import { and, desc, eq } from "drizzle-orm"

import { db } from "@/lib/db"
import {
  runScreenshots,
  stepCache,
  workflowRuns,
  workflows,
} from "@/lib/db/schema"
import type { WorkflowGraph } from "./nodes/workflow-graph"

export function listWorkflows(orgId: string) {
  return db
    .select()
    .from(workflows)
    .where(eq(workflows.orgId, orgId))
    .orderBy(desc(workflows.createdAt))
}

export function createWorkflow(
  orgId: string,
  name: string,
  graph: WorkflowGraph
) {
  return db.insert(workflows).values({ orgId, name, graph }).returning()
}

export async function getWorkflow(orgId: string, id: string) {
  const [workflow] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.orgId, orgId), eq(workflows.id, id)))

  return workflow
}

export function updateWorkflowGraph(
  orgId: string,
  id: string,
  graph: WorkflowGraph
) {
  return db
    .update(workflows)
    .set({ graph, updatedAt: new Date() })
    .where(and(eq(workflows.orgId, orgId), eq(workflows.id, id)))
}

export function deleteWorkflow(orgId: string, id: string) {
  return db
    .delete(workflows)
    .where(and(eq(workflows.orgId, orgId), eq(workflows.id, id)))
    .returning({
      id: workflows.id,
      triggerScheduleId: workflows.triggerScheduleId,
    })
}

export function insertRun(
  run: Pick<
    typeof workflowRuns.$inferInsert,
    "id" | "workflowId" | "orgId" | "triggeredBy" | "trigger" | "inputs"
  >
) {
  return db
    .insert(workflowRuns)
    .values({ ...run, status: "running" })
    .onConflictDoNothing()
}

export async function getRun(orgId: string, runId: string) {
  const [run] = await db
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.id, runId)))

  return run
}

// Runs are capped at 30 minutes, so one still marked running long after that
// had its worker die before it could save the result.
const STALE_RUN_MS = 35 * 60 * 1000

// Recent runs for the history list, newest first.
export async function listRuns(orgId: string, workflowId: string, limit = 25) {
  const rows = await db
    .select({
      id: workflowRuns.id,
      status: workflowRuns.status,
      state: workflowRuns.state,
      error: workflowRuns.error,
      startedAt: workflowRuns.startedAt,
      trigger: workflowRuns.trigger,
    })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.orgId, orgId),
        eq(workflowRuns.workflowId, workflowId)
      )
    )
    .orderBy(desc(workflowRuns.startedAt))
    .limit(limit)

  const now = Date.now()
  return rows.map((row) =>
    row.status === "running" && now - row.startedAt.getTime() > STALE_RUN_MS
      ? {
          ...row,
          status: "failed" as const,
          error: row.error ?? "The run did not finish",
        }
      : row
  )
}

export async function getRunScreenshot(
  orgId: string,
  runId: string,
  nodeId: string
) {
  const [row] = await db
    .select({ image: runScreenshots.image })
    .from(runScreenshots)
    .innerJoin(workflowRuns, eq(workflowRuns.id, runScreenshots.runId))
    .where(
      and(
        eq(workflowRuns.orgId, orgId),
        eq(runScreenshots.runId, runId),
        eq(runScreenshots.nodeId, nodeId)
      )
    )

  return row
}

// Forgets what the workflow's Act steps resolved to, so the next run asks the
// AI again. Returns how many cached steps were removed.
export async function clearStepCache(workflowId: string) {
  const removed = await db
    .delete(stepCache)
    .where(eq(stepCache.workflowId, workflowId))
    .returning({ nodeId: stepCache.nodeId })
  return removed.length
}
