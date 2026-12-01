import { and, desc, eq } from "drizzle-orm"

import { db } from "@/lib/db"
import { workflowRuns, workflows } from "@/lib/db/schema"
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
    .returning({ id: workflows.id })
}

export function insertRun(
  run: Pick<
    typeof workflowRuns.$inferInsert,
    "id" | "workflowId" | "orgId" | "triggeredBy"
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
