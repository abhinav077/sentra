// Graph helpers shared by the editor (Next.js) and the run-workflow task
// (Trigger.dev). Keep this file free of React / registry imports so the task
// bundle stays small.

import type { WorkflowGraph } from "../nodes/workflow-graph"

type GraphNode = WorkflowGraph["nodes"][number]
type GraphEdge = WorkflowGraph["edges"][number]

export type StepStatus =
  "pending" | "running" | "success" | "failed" | "skipped" | "stopped"

// AI tokens used by a step (or summed over a run).
export type TokenUsage = { inputTokens: number; outputTokens: number }

export type StepState = {
  status: StepStatus
  startedAt?: string
  durationMs?: number
  output?: Record<string, unknown>
  error?: string
  usage?: TokenUsage
  // A screenshot of the page after the step, served by
  // /api/runs/<runId>/screenshots/<nodeId>.
  hasScreenshot?: boolean
  // Act steps: "miss" = resolved by the AI and cached, "hit" = replayed from
  // the cache without the AI, "healed" = the cached action broke and the AI
  // repaired it.
  cache?: StepCacheStatus
  // Earlier attempts that failed before the step was tried again.
  retries?: StepRetry[]
}

export type StepRetry = { error: string; durationMs: number }

export type StepCacheStatus = "miss" | "hit" | "healed"

export type BrowserInfo = {
  provider: "browserbase" | "local"
  sessionId?: string
}

// Published as run metadata under the "run" key, read live by the editor, and
// saved to workflow_runs.state when the run ends.
export type RunState = {
  order: string[]
  steps: Record<string, StepState>
  browser?: BrowserInfo
  usage?: TokenUsage
  browserSeconds?: number
  costUsd?: number
}

// Steps a cancelled run never finished.
export function markStopped(state: RunState): RunState {
  return {
    ...state,
    steps: Object.fromEntries(
      Object.entries(state.steps).map(([id, step]) => [
        id,
        step.status === "running" || step.status === "pending"
          ? { ...step, status: "stopped" as const }
          : step,
      ])
    ),
  }
}

// What started a run.
export type RunTrigger = "manual" | "schedule" | "webhook"

// The values a run was started with, by input name. The Start step outputs
// them, so later steps reference them as {{Start.<name>}}.
export type RunInputs = Record<string, string>

// Caps a run must stay within, set from the org's plan when the run starts.
export type RunLimits = {
  // Steps the run may execute in total (each pass of a loop counts).
  maxSteps: number
}

export type RunWorkflowPayload = {
  workflowId: string
  orgId: string
  triggeredBy?: string
  trigger?: RunTrigger
  inputs?: RunInputs
  limits?: RunLimits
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

// True when adding source → target would close a loop (or links a node to itself).
export function wouldCreateCycle(
  graph: WorkflowGraph,
  source: string,
  target: string
) {
  return source === target || getAncestors(graph, source).includes(target)
}

const titleReference = (title: string) =>
  new RegExp(
    `\\{\\{\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`,
    "g"
  )

// Rewrites {{Old Title.key}} to {{New Title.key}} in a field value.
export function renameReferences(value: string, from: string, to: string) {
  return value.replace(titleReference(from), `{{${to}.`)
}

// The titles referenced as {{Title.key}} in a value.
export function getReferencedTitles(value: string) {
  return [...value.matchAll(referencePattern)].map((match) => match[1].trim())
}

// Every {{Title.key}} reference in a value.
export function getReferences(value: string) {
  return [...value.matchAll(referencePattern)].map((match) => ({
    title: match[1].trim(),
    key: match[2],
  }))
}

type FlowNode = GraphNode & { [key: string]: unknown }
type FlowEdge = GraphEdge & { [key: string]: unknown }

// Strips React Flow's UI-only fields (selected, measured, ...) so the graph
// can be saved or sent to a run.
export function toGraph(nodes: FlowNode[], edges: FlowEdge[]): WorkflowGraph {
  return {
    nodes: nodes.map(({ id, type, position, data }) => ({
      id,
      type,
      position,
      data,
    })),
    edges: edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({
      id,
      source,
      target,
      sourceHandle,
      targetHandle,
      type: "workflow",
    })),
  }
}
