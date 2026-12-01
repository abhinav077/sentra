import { and, desc, eq, inArray } from "drizzle-orm"

import { db } from "@/lib/db"
import { workflowVersions, type WorkflowVersion } from "@/lib/db/schema"
import {
  cleanLabel,
  countSteps,
  MAX_LISTED_VERSIONS,
  sameGraph,
  versionsToPrune,
} from "./lib"

// Every query here is scoped to the org and the workflow. Callers check that
// the workflow belongs to the org before saving a version of it.

// A version as the history list shows it: everything but the graph.
export type VersionSummary = Pick<
  WorkflowVersion,
  "id" | "label" | "source" | "createdBy" | "createdAt"
> & { steps: number }

function toSummary({
  id,
  label,
  source,
  createdBy,
  createdAt,
  graph,
}: WorkflowVersion): VersionSummary {
  return { id, label, source, createdBy, createdAt, steps: countSteps(graph) }
}

function scope(orgId: string, workflowId: string) {
  return and(
    eq(workflowVersions.orgId, orgId),
    eq(workflowVersions.workflowId, workflowId)
  )
}

type NewVersion = Pick<
  typeof workflowVersions.$inferInsert,
  "orgId" | "workflowId" | "graph" | "source" | "label" | "createdBy"
>

export async function saveVersion(version: NewVersion) {
  const [saved] = await db
    .insert(workflowVersions)
    .values({ ...version, label: cleanLabel(version.label) })
    .returning()
  return toSummary(saved)
}

// The workflow's versions, newest first.
export async function listVersions(orgId: string, workflowId: string) {
  const rows = await db
    .select()
    .from(workflowVersions)
    .where(scope(orgId, workflowId))
    .orderBy(desc(workflowVersions.createdAt))
    .limit(MAX_LISTED_VERSIONS)
  return rows.map(toSummary)
}

// One version with its graph, for restoring.
export async function getVersion(
  orgId: string,
  workflowId: string,
  versionId: string
) {
  const [version] = await db
    .select()
    .from(workflowVersions)
    .where(and(scope(orgId, workflowId), eq(workflowVersions.id, versionId)))
  return version
}

export async function getLatestVersion(orgId: string, workflowId: string) {
  const [version] = await db
    .select()
    .from(workflowVersions)
    .where(scope(orgId, workflowId))
    .orderBy(desc(workflowVersions.createdAt))
    .limit(1)
  return version
}

// Names a version, or removes its name when the label is empty.
export async function renameVersion(
  orgId: string,
  workflowId: string,
  versionId: string,
  label: string | null
) {
  const [renamed] = await db
    .update(workflowVersions)
    .set({ label: cleanLabel(label) })
    .where(and(scope(orgId, workflowId), eq(workflowVersions.id, versionId)))
    .returning()
  return renamed ? toSummary(renamed) : undefined
}

export async function deleteVersion(
  orgId: string,
  workflowId: string,
  versionId: string
) {
  const removed = await db
    .delete(workflowVersions)
    .where(and(scope(orgId, workflowId), eq(workflowVersions.id, versionId)))
    .returning({ id: workflowVersions.id })
  return removed.length > 0
}

// Removes the oldest automatic versions beyond the number we keep. Returns
// how many were removed.
export async function pruneAutoVersions(
  orgId: string,
  workflowId: string,
  keep?: number
) {
  const rows = await db
    .select({
      id: workflowVersions.id,
      source: workflowVersions.source,
      label: workflowVersions.label,
      createdAt: workflowVersions.createdAt,
    })
    .from(workflowVersions)
    .where(scope(orgId, workflowId))

  const ids = versionsToPrune(rows, keep)
  if (ids.length === 0) return 0

  await db
    .delete(workflowVersions)
    .where(and(scope(orgId, workflowId), inArray(workflowVersions.id, ids)))
  return ids.length
}

// Saves the graph as an automatic version, unless the newest version already
// holds exactly this graph. Used when a run starts and before a restore, so
// the canvas can always be brought back. Returns the new version, if any.
export async function saveAutoVersion(
  version: Omit<NewVersion, "source" | "label">
) {
  const latest = await getLatestVersion(version.orgId, version.workflowId)
  if (latest && sameGraph(latest.graph, version.graph)) return undefined

  const saved = await saveVersion({ ...version, source: "auto" })
  await pruneAutoVersions(version.orgId, version.workflowId)
  return saved
}
