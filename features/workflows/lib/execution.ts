// Graph helpers shared by the editor (Next.js) and the run-workflow task
// (Trigger.dev). Keep this file free of React / registry imports so the task
// bundle stays small.

import type { WorkflowGraph } from "../nodes/workflow-graph"

type GraphNode = WorkflowGraph["nodes"][number]
type GraphEdge = WorkflowGraph["edges"][number]

export type StepStatus =
  "pending" | "running" | "success" | "failed" | "skipped"

export type StepState = {
  status: StepStatus
  startedAt?: string
  durationMs?: number
  output?: Record<string, unknown>
  error?: string
}

// Published as run metadata under the "run" key, read live by the editor.
export type RunState = {
  order: string[]
  steps: Record<string, StepState>
}

export type RunWorkflowPayload = {
  workflowId: string
  graph: WorkflowGraph
}

function outgoing(edges: GraphEdge[]) {
  const map = new Map<string, string[]>()
  for (const edge of edges) {
    map.set(edge.source, [...(map.get(edge.source) ?? []), edge.target])
  }
  return map
}

function incoming(edges: GraphEdge[]) {
  const map = new Map<string, string[]>()
  for (const edge of edges) {
    map.set(edge.target, [...(map.get(edge.target) ?? []), edge.source])
  }
  return map
}

export function findTrigger(graph: WorkflowGraph): GraphNode | undefined {
  return graph.nodes.find((node) => node.data.kind === "trigger")
}

// Every node reachable from the trigger, in an order where each node comes
// after all of its reachable parents. Throws on a cycle.
export function getExecutionOrder(graph: WorkflowGraph): string[] {
  const trigger = findTrigger(graph)
  if (!trigger) return []

  const known = new Set(graph.nodes.map((node) => node.id))
  const edges = graph.edges.filter(
    (edge) => known.has(edge.source) && known.has(edge.target)
  )
  const out = outgoing(edges)

  const reachable = new Set<string>([trigger.id])
  const queue = [trigger.id]
  while (queue.length > 0) {
    const id = queue.shift()!
    for (const next of out.get(id) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next)
        queue.push(next)
      }
    }
  }

  // Kahn's algorithm over the reachable subgraph.
  const inDegree = new Map<string, number>()
  for (const id of reachable) inDegree.set(id, 0)
  for (const edge of edges) {
    if (reachable.has(edge.source) && reachable.has(edge.target)) {
      inDegree.set(edge.target, inDegree.get(edge.target)! + 1)
    }
  }

  const ready = [...reachable].filter((id) => inDegree.get(id) === 0)
  const order: string[] = []
  while (ready.length > 0) {
    const id = ready.shift()!
    order.push(id)
    for (const next of out.get(id) ?? []) {
      if (!reachable.has(next)) continue
      const degree = inDegree.get(next)! - 1
      inDegree.set(next, degree)
      if (degree === 0) ready.push(next)
    }
  }

  if (order.length !== reachable.size) {
    throw new Error("The workflow contains a loop. Remove it and try again.")
  }

  return order
}

// All nodes upstream of nodeId (its parents, their parents, ...).
export function getAncestors(graph: WorkflowGraph, nodeId: string): string[] {
  const into = incoming(graph.edges)
  const seen = new Set<string>()
  const stack = [...(into.get(nodeId) ?? [])]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (seen.has(id) || id === nodeId) continue
    seen.add(id)
    stack.push(...(into.get(id) ?? []))
  }
  return [...seen]
}

export function createReference(title: string, key: string) {
  return `{{${title}.${key}}}`
}

const referencePattern = /\{\{\s*(.+?)\.([A-Za-z0-9_]+)\s*\}\}/g

function stringify(value: unknown) {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  return JSON.stringify(value, null, 2)
}

// Replaces {{Title.key}} references with the outputs of finished nodes.
// Unknown references are left untouched so the user can spot them.
export function resolveTemplate(
  template: string,
  outputsByTitle: Map<string, Record<string, unknown>>
) {
  return template.replace(referencePattern, (match, title, key) => {
    const output = outputsByTitle.get(String(title).trim())
    if (!output || !(key in output)) return match
    return stringify(output[key])
  })
}

export function formatDuration(ms: number) {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${(seconds - minutes * 60).toFixed(1)}s`
}
