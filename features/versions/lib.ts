// Pure helpers for version history: comparing graphs, choosing which
// automatic versions to drop, and the words the list shows. No React, SDK or
// database imports, so the unit tests can load this file directly.

import type { WorkflowVersion } from "@/lib/db/schema"
import { toGraph } from "../workflows/lib/execution.ts"
import type { WorkflowGraph } from "../workflows/nodes/workflow-graph"

// Automatic versions kept per workflow. Older ones are removed; versions a
// person saved or named never are.
export const MAX_AUTO_VERSIONS = 20

export const MAX_VERSION_LABEL = 80

// The most versions the dialog lists.
export const MAX_LISTED_VERSIONS = 100

// A graph larger than this isn't saved as a version.
const MAX_GRAPH_NODES = 500
const MAX_GRAPH_BYTES = 1_000_000

export type VersionSource = WorkflowVersion["source"]

// Rebuilds a value with its object keys in alphabetical order. Postgres
// returns jsonb with the keys reordered, so graphs are compared this way.
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, sortKeys(item)])
  )
}

const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0

// What makes two graphs the same workflow: the steps (with their values and
// where they sit) and how they are wired. The order of the lists, the order
// of keys, and UI-only fields (selection, measured size) don't count.
function fingerprint(graph: WorkflowGraph) {
  return JSON.stringify(
    sortKeys({
      nodes: [...graph.nodes]
        .sort(byId)
        .map(({ id, type, position, data }) => ({
          id,
          type,
          position: { x: position.x, y: position.y },
          data,
        })),
      edges: [...graph.edges]
        .sort(byId)
        .map(({ id, source, target, sourceHandle, targetHandle }) => ({
          id,
          source,
          target,
          // "No handle" is saved as null by some paths and left out by others.
          sourceHandle: sourceHandle ?? null,
          targetHandle: targetHandle ?? null,
        })),
    })
  )
}

export function sameGraph(a: WorkflowGraph, b: WorkflowGraph) {
  return fingerprint(a) === fingerprint(b)
}

// The steps of a workflow, not counting the trigger.
export function countSteps(graph: WorkflowGraph) {
  return graph.nodes.filter((node) => node.data?.kind !== "trigger").length
}

// "No steps", "1 step", "5 steps".
export function stepCountLabel(count: number) {
  if (count === 0) return "No steps"
  return `${count} step${count === 1 ? "" : "s"}`
}

// A name as typed by the user: trimmed, on one line, not too long. Null when
// nothing is left.
export function cleanLabel(raw: string | null | undefined) {
  const label = (raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_VERSION_LABEL)
  return label || null
}

export function versionTitle(version: Pick<WorkflowVersion, "label">) {
  return version.label?.trim() || "Untitled version"
}

// How a version came to be, with the person's name when there is one:
// "Saved by Ada", "Saved automatically", "Restored by Ada".
export function describeSource(source: VersionSource, name?: string) {
  if (source === "auto") return "Saved automatically"
  const verb = source === "restore" ? "Restored" : "Saved"
  return name ? `${verb} by ${name}` : verb
}

// The automatic versions to delete so that only the newest `keep` remain.
// Versions a person saved, restored to or named are never chosen.
export function versionsToPrune(
  versions: Pick<WorkflowVersion, "id" | "source" | "label" | "createdAt">[],
  keep = MAX_AUTO_VERSIONS
) {
  return versions
    .filter((version) => version.source === "auto" && !version.label?.trim())
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
    .slice(Math.max(0, keep))
    .map((version) => version.id)
}

// Checks that something sent by the browser is a graph and returns it without
// UI-only fields. Undefined when it isn't one or is too large to keep.
export function cleanGraph(input: unknown): WorkflowGraph | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { nodes, edges } = input as Partial<WorkflowGraph>
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return undefined
  if (nodes.length === 0 || nodes.length > MAX_GRAPH_NODES) return undefined

  const validNodes = nodes.every(
    (node) =>
      typeof node?.id === "string" &&
      typeof node.position?.x === "number" &&
      typeof node.position?.y === "number" &&
      typeof node.data?.type === "string" &&
      typeof node.data?.title === "string"
  )
  const validEdges = edges.every(
    (edge) =>
      typeof edge?.id === "string" &&
      typeof edge.source === "string" &&
      typeof edge.target === "string"
  )
  if (!validNodes || !validEdges) return undefined

  const graph = toGraph(nodes, edges)
  if (JSON.stringify(graph).length > MAX_GRAPH_BYTES) return undefined
  return graph
}
