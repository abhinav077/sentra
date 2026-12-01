"use server"

import { auth } from "@clerk/nextjs/server"

import { getWorkflow } from "@/features/workflows/data"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import {
  deleteVersion,
  getVersion,
  listVersions,
  renameVersion,
  saveAutoVersion,
  saveVersion,
  type VersionSummary,
} from "./data"
import { cleanGraph } from "./lib"

// The signed-in user and their org, once the workflow is known to belong to
// that org. Null when it doesn't (or no longer exists).
async function requireWorkflow(workflowId: string) {
  const { orgId, userId } = await auth()
  if (!orgId || !userId) {
    throw new Error("No active organization")
  }

  if (!(await getWorkflow(orgId, workflowId))) return null
  return { orgId, userId }
}

type Failure = { ok: false; message: string }

const NOT_FOUND: Failure = { ok: false, message: "Workflow not found." }
const VERSION_GONE: Failure = {
  ok: false,
  message: "That version no longer exists.",
}
const BAD_GRAPH: Failure = {
  ok: false,
  message: "This workflow is too large to save as a version.",
}

export async function listVersionsAction(
  workflowId: string
): Promise<{ ok: true; versions: VersionSummary[] } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  return { ok: true, versions: await listVersions(scope.orgId, workflowId) }
}

// Saves the canvas as it is now (sent by the browser, which may be a moment
// ahead of the autosaved copy) as a version, with an optional name.
export async function saveVersionAction(
  workflowId: string,
  graph: WorkflowGraph,
  label?: string
): Promise<{ ok: true; version: VersionSummary } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const cleaned = cleanGraph(graph)
  if (!cleaned) return BAD_GRAPH

  const version = await saveVersion({
    orgId: scope.orgId,
    workflowId,
    graph: cleaned,
    source: "manual",
    label,
    createdBy: scope.userId,
  })
  return { ok: true, version }
}

export async function renameVersionAction(
  workflowId: string,
  versionId: string,
  label: string
): Promise<{ ok: true; version: VersionSummary } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const version = await renameVersion(scope.orgId, workflowId, versionId, label)
  return version ? { ok: true, version } : VERSION_GONE
}

export async function deleteVersionAction(
  workflowId: string,
  versionId: string
): Promise<{ ok: true } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const deleted = await deleteVersion(scope.orgId, workflowId, versionId)
  return deleted ? { ok: true } : VERSION_GONE
}

// The first half of a restore: keeps the canvas as it is now as an automatic
// version (so nothing is lost) and returns the graph to restore. The browser
// then puts that graph on the live canvas, which is what collaborators see.
export async function startRestoreAction(
  workflowId: string,
  versionId: string,
  currentGraph: WorkflowGraph
): Promise<{ ok: true; graph: WorkflowGraph; backedUp: boolean } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const version = await getVersion(scope.orgId, workflowId, versionId)
  if (!version) return VERSION_GONE

  const current = cleanGraph(currentGraph)
  if (!current) return BAD_GRAPH

  const backup = await saveAutoVersion({
    orgId: scope.orgId,
    workflowId,
    graph: current,
    createdBy: scope.userId,
  })
  return { ok: true, graph: version.graph, backedUp: !!backup }
}

// The second half, once the canvas shows the restored graph: records the
// restore in the history, under the name of the version it came from.
export async function finishRestoreAction(
  workflowId: string,
  versionId: string
): Promise<{ ok: true; version: VersionSummary } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const version = await getVersion(scope.orgId, workflowId, versionId)
  if (!version) return VERSION_GONE

  const restored = await saveVersion({
    orgId: scope.orgId,
    workflowId,
    graph: version.graph,
    source: "restore",
    label: version.label,
    createdBy: scope.userId,
  })
  return { ok: true, version: restored }
}
