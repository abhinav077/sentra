"use server"

import { auth } from "@clerk/nextjs/server"
import { runs, tasks } from "@trigger.dev/sdk"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { after } from "next/server"

import { getLiveblocks } from "@/lib/liveblocks"
import type { runWorkflowTask } from "@/src/trigger/run-workflow"
import {
  clearStepCache,
  createWorkflow,
  deleteWorkflow,
  insertRun,
  getRun,
  getWorkflow,
  updateWorkflowGraph,
} from "./data"
import { validateWorkflow, type ValidationIssue } from "./lib/validate"
import { createStarterGraph, type WorkflowGraph } from "./nodes/workflow-graph"

async function requireOrg() {
  const { orgId } = await auth()

  if (!orgId) {
    throw new Error("No active organization")
  }

  return orgId
}

async function requireOrgUser() {
  const { orgId, userId } = await auth()

  if (!orgId || !userId) {
    throw new Error("No active organization")
  }

  return { orgId, userId }
}

export async function createWorkflowAction(name: string) {
  const orgId = await requireOrg()

  const [workflow] = await createWorkflow(orgId, name, createStarterGraph())

  revalidatePath("/workflows", "layout")
  redirect(`/workflows/${workflow.id}`)
}

export async function updateWorkflowGraphAction(
  workflowId: string,
  graph: WorkflowGraph
) {
  const orgId = await requireOrg()

  await updateWorkflowGraph(orgId, workflowId, graph)
}

export async function deleteWorkflowAction(workflowId: string) {
  const orgId = await requireOrg()

  const [deleted] = await deleteWorkflow(orgId, workflowId)

  if (deleted) {
    // The canvas lives in a Liveblocks room named after the workflow. Clean it
    // up after responding so the user isn't kept waiting.
    after(() =>
      getLiveblocks()
        .deleteRoom(workflowId)
        .catch(() => undefined)
    )
  }

  // The client navigates home itself once this resolves.
  revalidatePath("/", "layout")
}

export type RunWorkflowResult =
  { ok: true; runId: string } | { ok: false; issues: ValidationIssue[] }

// Runs the graph as it currently is on the canvas (which may be a few
// milliseconds ahead of the debounced copy in the database).
export async function runWorkflowAction(
  workflowId: string,
  graph: WorkflowGraph
): Promise<RunWorkflowResult> {
  const { orgId, userId } = await requireOrgUser()

  const workflow = await getWorkflow(orgId, workflowId)
  if (!workflow) {
    return { ok: false, issues: [{ message: "Workflow not found." }] }
  }

  const issues = validateWorkflow(graph)
  if (issues.length > 0) {
    return { ok: false, issues }
  }

  await updateWorkflowGraph(orgId, workflowId, graph)

  const handle = await tasks.trigger<typeof runWorkflowTask>(
    "run-workflow",
    { workflowId, orgId, triggeredBy: userId, graph },
    { tags: [`org:${orgId}`, `workflow:${workflowId}`] }
  )

  // The task inserts this row too, so a failure here isn't fatal.
  await insertRun({
    id: handle.id,
    workflowId,
    orgId,
    triggeredBy: userId,
  }).catch(() => undefined)

  return { ok: true, runId: handle.id }
}

export async function cancelRunAction(runId: string) {
  const orgId = await requireOrg()

  if (!(await getRun(orgId, runId))) {
    throw new Error("Run not found")
  }

  await runs.cancel(runId)
}

export async function clearStepCacheAction(workflowId: string) {
  const orgId = await requireOrg()

  if (!(await getWorkflow(orgId, workflowId))) {
    throw new Error("Workflow not found")
  }

  return clearStepCache(workflowId)
}

// The saved result of a run once it has finished (null while it's running).
// Realtime metadata can miss a run's last update, so the editor reads the
// final state from the database.
export async function getFinishedRunAction(runId: string) {
  const orgId = await requireOrg()
  const run = await getRun(orgId, runId)
  if (!run || run.status === "running") return null

  const { id, status, state, error, startedAt } = run
  return { id, status, state, error, startedAt }
}
