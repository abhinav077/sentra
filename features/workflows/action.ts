"use server"

import { auth } from "@clerk/nextjs/server"
import { runs } from "@trigger.dev/sdk"
import { NoObjectGeneratedError } from "ai"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { after } from "next/server"

import { getOrgPlan } from "@/features/billing/server"
import { saveAutoVersion } from "@/features/versions/data"
import { getLiveblocks } from "@/lib/liveblocks"
import { rateLimit, rateLimitMessage } from "@/lib/rate-limit"
import { classifyError } from "@/src/trigger/retry"
import { nodeCatalog, proposeStepFix, proposeWorkflow } from "./ai"
import {
  getRunScreenshot,
  clearStepCache,
  createWorkflow,
  deleteWorkflow,
  getRun,
  getWorkflow,
  updateWorkflowGraph,
} from "./data"
import type { GraphChange } from "./lib/ai-workflow"
import {
  findTrigger,
  getAncestors,
  resolveTemplate,
  type RunInputs,
} from "./lib/execution"
import {
  EXTRACT_FIELD_TYPE_LABELS,
  parseExtractFields,
} from "./lib/extract-fields"
import { graphSizeProblem } from "./lib/graph-limits"
import { inputsForRun } from "./lib/run-inputs"
import { validateWorkflow, type ValidationIssue } from "./lib/validate"
import { createStarterGraph, type WorkflowGraph } from "./nodes/workflow-graph"
import { startWorkflowRun } from "./start-run"
import { removeTriggerSchedule } from "./triggers"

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

  const limited = await rateLimit("create", orgId)
  if (!limited.ok) throw new Error(rateLimitMessage(limited))

  const [workflow] = await createWorkflow(orgId, name, createStarterGraph())

  revalidatePath("/workflows", "layout")
  redirect(`/workflows/${workflow.id}`)
}

export async function updateWorkflowGraphAction(
  workflowId: string,
  graph: WorkflowGraph
) {
  const orgId = await requireOrg()

  // The graph comes from the browser: refuse one that is too large to keep.
  const tooLarge = graphSizeProblem(graph)
  if (tooLarge) throw new Error(tooLarge)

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
    // Its schedule would keep firing otherwise. (If this fails, the
    // scheduled task removes the schedule the next time it fires.)
    const scheduleId = deleted.triggerScheduleId
    if (scheduleId) {
      after(() => removeTriggerSchedule(scheduleId).catch(() => undefined))
    }
  }

  // The client navigates home itself once this resolves.
  revalidatePath("/", "layout")
}

export type RunWorkflowResult =
  | { ok: true; runId: string }
  // `limit` is set when the org's plan or a rate limit stopped the run,
  // rather than a problem with the graph; `upgrade` when the Pro plan would
  // have allowed it.
  | {
      ok: false
      issues: ValidationIssue[]
      limit?: boolean
      upgrade?: boolean
    }

// Runs the graph as it currently is on the canvas (which may be a few
// milliseconds ahead of the debounced copy in the database).
export async function runWorkflowAction(
  workflowId: string,
  graph: WorkflowGraph,
  inputs?: RunInputs
): Promise<RunWorkflowResult> {
  const { orgId, userId } = await requireOrgUser()

  const limited = await rateLimit("run", orgId)
  if (!limited.ok) {
    return {
      ok: false,
      issues: [{ message: rateLimitMessage(limited) }],
      limit: true,
    }
  }

  const workflow = await getWorkflow(orgId, workflowId)
  if (!workflow) {
    return { ok: false, issues: [{ message: "Workflow not found." }] }
  }

  const tooLarge = graphSizeProblem(graph)
  if (tooLarge) {
    return { ok: false, issues: [{ message: tooLarge }] }
  }

  const issues = validateWorkflow(graph)
  if (issues.length > 0) {
    return { ok: false, issues }
  }

  // Only the inputs the Start step defines, with defaults filled in.
  const resolved = inputsForRun(graph, inputs)
  if (!resolved.ok) {
    return {
      ok: false,
      issues: [{ nodeId: findTrigger(graph)?.id, message: resolved.message }],
    }
  }

  await updateWorkflowGraph(orgId, workflowId, graph)

  const started = await startWorkflowRun({
    workflowId,
    orgId,
    graph,
    trigger: "manual",
    triggeredBy: userId,
    inputs: resolved.inputs,
  })
  if (!started.ok) {
    return {
      ok: false,
      issues: [{ message: started.message }],
      limit: true,
      upgrade: (await getOrgPlan(orgId)) === "free",
    }
  }

  // Keep a version of what ran (unless the newest version is already this
  // graph), after responding so Run isn't slowed.
  after(() =>
    saveAutoVersion({ orgId, workflowId, graph, createdBy: userId }).catch(
      () => undefined
    )
  )

  return { ok: true, runId: started.runId }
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

  const { id, status, state, error, startedAt, trigger } = run
  return { id, status, state, error, startedAt, trigger }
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

  const limited = await rateLimit("ai", orgId)
  if (!limited.ok) return { ok: false, message: rateLimitMessage(limited) }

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
    if ("message" in proposal) return { ok: false, message: proposal.message }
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

export type StepFix = {
  // False when editing the step can't help (a missing key, a busy provider…).
  fixable: boolean
  explanation: string
  changes: {
    key: string
    label: string
    // The new value to store in the node.
    value: string
    // The old and new value as shown to the user.
    before: string
    after: string
  }[]
}

export type SuggestFixResult =
  { ok: true; fix: StepFix } | { ok: false; message: string }

function shorten(value: unknown, max = 500) {
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max)}…` : text
}

// Fix with AI: looks at a failed step of a run (its error, earlier attempts,
// what ran before it and its screenshot) and proposes new values for the
// step's fields. `graph` is the canvas as it is now; nothing is saved here.
export async function suggestStepFixAction(
  workflowId: string,
  runId: string,
  nodeId: string,
  graph: WorkflowGraph
): Promise<SuggestFixResult> {
  const orgId = await requireOrg()

  const run = await getRun(orgId, runId)
  const step = run?.state?.steps[nodeId]
  if (!run || run.workflowId !== workflowId || !step) {
    return { ok: false, message: "Run not found." }
  }
  if (step.status !== "failed") {
    return { ok: false, message: "This step didn't fail." }
  }
  const node = graph.nodes.find((candidate) => candidate.id === nodeId)
  const def = node ? nodeCatalog[node.data.type] : undefined
  if (!node || !def) {
    return { ok: false, message: "This step is no longer on the canvas." }
  }

  const limited = await rateLimit("ai", orgId)
  if (!limited.ok) return { ok: false, message: rateLimitMessage(limited) }

  const error = step.error ?? "The step failed."
  const unfixable = (explanation: string): SuggestFixResult => ({
    ok: true,
    fix: { fixable: false, explanation, changes: [] },
  })

  // Failures that have nothing to do with the step need no AI request.
  const kind = classifyError(error)
  if (kind === "rate-limit") {
    return unfixable(
      "The AI provider's request limit was reached, so the step itself is fine. Wait a minute and run the workflow again."
    )
  }
  if (kind === "overloaded") {
    return unfixable(
      "The AI provider was too busy to answer, so the step itself is fine. Run the workflow again in a moment."
    )
  }
  if (/is not configured/.test(error)) {
    return unfixable(
      `${error}. That is a setting on the server, not something in this step: add it to the environment and restart the worker.`
    )
  }

  // What the earlier steps did, and the step's fields as they actually ran.
  const state = run.state!
  const nodesById = new Map(graph.nodes.map((item) => [item.id, item]))
  const ancestors = new Set(getAncestors(graph, nodeId))
  const outputsByTitle = new Map<string, Record<string, unknown>>()
  const before = state.order
    .filter((id) => ancestors.has(id))
    .flatMap((id) => {
      const earlier = nodesById.get(id)
      const output = state.steps[id]?.output
      if (!earlier || earlier.data.kind === "trigger") return []
      if (output) outputsByTitle.set(earlier.data.title, output)
      return [
        {
          title: earlier.data.title,
          type: earlier.data.type,
          fields: earlier.data.values,
          output: output ? shorten(output) : undefined,
        },
      ]
    })
  const values = node.data.values ?? {}
  const resolvedValues = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      shorten(resolveTemplate(value, outputsByTitle), 2000),
    ])
  )

  try {
    const screenshot = step.hasScreenshot
      ? await getRunScreenshot(orgId, runId, nodeId).catch(() => undefined)
      : undefined

    const proposal = await proposeStepFix({
      type: node.data.type,
      title: node.data.title,
      values,
      resolvedValues,
      error,
      earlierErrors: (step.retries ?? []).map((retry) => retry.error),
      before,
      screenshot: screenshot?.image,
    })

    const show = (key: string, value: string) =>
      def.fields.find((field) => field.key === key)?.input === "fields"
        ? parseExtractFields(value)
            .map(
              (field) =>
                `${field.name} (${EXTRACT_FIELD_TYPE_LABELS[field.type]})`
            )
            .join(", ")
        : value
    const changes = def.fields.flatMap((field) => {
      const value = proposal.values[field.key]
      const current = values[field.key] ?? ""
      if (value === undefined || value === current) return []
      return [
        {
          key: field.key,
          label: field.label,
          value,
          before: show(field.key, current),
          after: show(field.key, value),
        },
      ]
    })

    const explanation =
      proposal.explanation || "The AI didn't explain its suggestion."
    return {
      ok: true,
      fix:
        proposal.fixable && changes.length > 0
          ? { fixable: true, explanation, changes }
          : { fixable: false, explanation, changes: [] },
    }
  } catch (error) {
    console.error("Fix with AI failed", error)
    return {
      ok: false,
      message: NoObjectGeneratedError.isInstance(error)
        ? "The AI's answer wasn't usable. Try again."
        : aiErrorMessage(error),
    }
  }
}
