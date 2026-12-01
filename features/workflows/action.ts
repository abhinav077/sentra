"use server"

import { auth } from "@clerk/nextjs/server"
import { runs, tasks } from "@trigger.dev/sdk"
import { NoObjectGeneratedError } from "ai"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { after } from "next/server"

import { getLiveblocks } from "@/lib/liveblocks"
import { classifyError } from "@/src/trigger/retry"
import type { runWorkflowTask } from "@/src/trigger/run-workflow"
import { proposeWorkflow } from "./ai"
import {
  clearStepCache,
  createWorkflow,
  deleteWorkflow,
  insertRun,
  getRun,
  getWorkflow,
  updateWorkflowGraph,
} from "./data"
import type { GraphChange } from "./lib/ai-workflow"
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

// Why an AI request failed, in words for a toast.
function aiErrorMessage(error: unknown) {
  const kind = classifyError(error)
  if (kind === "rate-limit") {
    return "The AI's request limit has been reached. Try again in a minute."
  }
  if (kind === "overloaded" || kind === "timeout") {
    return "The AI is busy right now. Try again in a moment."
  }
  if (
    error instanceof Error &&
    /is not configured|STAGEHAND_MODEL/.test(error.message)
  ) {
    return error.message
  }
  return "The AI request failed. Try again."
}

const MAX_AI_REQUEST_LENGTH = 2000
const MAX_AI_GRAPH_NODES = 60

export type GenerateWorkflowResult =
  | { ok: true; graph: WorkflowGraph; change: GraphChange; note: string }
  | { ok: false; message: string }

// The AI builder: turns a request into steps, or edits the steps on the
// canvas. Returns the new graph for the client to apply (as one undo step);
// nothing is saved here.
export async function generateWorkflowAction(
  workflowId: string,
  request: string,
  graph: WorkflowGraph
): Promise<GenerateWorkflowResult> {
  const orgId = await requireOrg()

  if (!(await getWorkflow(orgId, workflowId))) {
    return { ok: false, message: "Workflow not found." }
  }

  const text = request.trim()
  if (text.length < 3) {
    return { ok: false, message: "Describe what the workflow should do." }
  }
  if (text.length > MAX_AI_REQUEST_LENGTH) {
    return {
      ok: false,
      message: `Keep the description under ${MAX_AI_REQUEST_LENGTH} characters.`,
    }
  }
  if (graph.nodes.length > MAX_AI_GRAPH_NODES) {
    return {
      ok: false,
      message: "This workflow is too large for the AI to edit.",
    }
  }

  try {
    const proposal = await proposeWorkflow(text, graph)
    if ("issues" in proposal) {
      console.warn("AI builder: unusable proposal", proposal.issues)
      return {
        ok: false,
        message:
          "The AI couldn't turn that into a valid workflow. Try describing it step by step.",
      }
    }
    return { ok: true, ...proposal }
  } catch (error) {
    console.error("AI builder failed", error)
    return {
      ok: false,
      message: NoObjectGeneratedError.isInstance(error)
        ? "The AI's answer wasn't usable. Try again, or describe it step by step."
        : aiErrorMessage(error),
    }
  }
}
