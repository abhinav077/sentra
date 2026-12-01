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
  // Why a step was skipped: the condition before it took the other branch
  // ("branch"), or its loop had nothing to go through ("no-items"). Without
  // it, an earlier step had failed.
  skipReason?: SkipReason
  // The output was too large for the run log and was shortened. Later steps
  // still received all of it.
  truncated?: boolean
  // A step inside a loop: the Loop step it repeats under, and what happened
  // in each pass. The fields above describe the latest pass.
  loop?: string
  passes?: StepPass[]
  // A Loop step: the pass in progress, and a short label for each item.
  progress?: { pass: number; total: number }
  items?: string[]
}

export type StepRetry = { error: string; durationMs: number }

export type SkipReason = "branch" | "no-items"

// One pass of a step inside a loop, kept small: a long loop has many.
export type StepPass = Pick<
  StepState,
  "status" | "durationMs" | "output" | "error" | "truncated" | "skipReason"
>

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
    throw new Error(
      "Some steps are connected in a circle. Remove one of those connections and try again."
    )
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

// ---------------------------------------------------------------------------
// Conditions and loops
// ---------------------------------------------------------------------------

// The outputs of the two step types that branch, by handle ID. An edge's
// sourceHandle says which one it leaves from.
export const BRANCH_HANDLES: Record<string, readonly string[]> = {
  condition: ["true", "false"],
  loop: ["each", "done"],
}

// The output an edge leaves a branching step from. An edge saved without a
// handle is drawn from the first one, so it counts as that.
export function edgeBranch(
  edge: Pick<GraphEdge, "sourceHandle">,
  sourceType: string
): string | undefined {
  const handles = BRANCH_HANDLES[sourceType]
  if (!handles) return undefined
  const handle = edge.sourceHandle ?? ""
  return handles.includes(handle) ? handle : handles[0]
}

// The first output of a branching step that nothing is connected to yet (or
// its first one). undefined for a step with a single output.
export function freeBranch(
  edges: Pick<GraphEdge, "source" | "sourceHandle">[],
  sourceId: string,
  sourceType: string
) {
  const handles = BRANCH_HANDLES[sourceType]
  if (!handles) return undefined
  const used = new Set(
    edges
      .filter((edge) => edge.source === sourceId)
      .map((edge) => edgeBranch(edge, sourceType))
  )
  return handles.find((handle) => !used.has(handle)) ?? handles[0]
}

// The steps a loop repeats: everything that can be reached from its "each"
// output.
function loopBody(graph: WorkflowGraph, loopId: string) {
  const out = new Map<string, GraphEdge[]>()
  for (const edge of graph.edges) {
    out.set(edge.source, [...(out.get(edge.source) ?? []), edge])
  }
  const body = new Set<string>()
  const queue = (out.get(loopId) ?? [])
    .filter((edge) => edgeBranch(edge, "loop") === "each")
    .map((edge) => edge.target)
  while (queue.length > 0) {
    const id = queue.shift()!
    if (body.has(id) || id === loopId) continue
    body.add(id)
    for (const edge of out.get(id) ?? []) queue.push(edge.target)
  }
  return body
}

// How a run walks the graph.
export type RunPlan = {
  // Every step that can run, as the console lists them: each loop is
  // followed by the steps it repeats.
  order: string[]
  // The steps outside any loop, in running order.
  main: string[]
  // For each loop, the steps it repeats, in running order.
  bodies: Record<string, string[]>
  // For each repeated step, its loop.
  loopOf: Record<string, string>
}

// Splits the steps into the main flow and the loops' bodies. Throws when the
// connections form a cycle. Expects a graph that passed checkControlFlow.
export function planRun(graph: WorkflowGraph): RunPlan {
  const sorted = getExecutionOrder(graph)
  const types = new Map<string, string>(
    graph.nodes.map((node) => [node.id, node.data.type])
  )
  const bodies: Record<string, string[]> = {}
  const loopOf: Record<string, string> = {}

  for (const id of sorted) {
    // A loop that sits inside another loop's body is left as a plain member.
    if (types.get(id) !== "loop" || loopOf[id]) continue
    const body = loopBody(graph, id)
    bodies[id] = sorted.filter((member) => body.has(member) && !loopOf[member])
    for (const member of bodies[id]) loopOf[member] = id
  }

  const main = sorted.filter((id) => !loopOf[id])
  return {
    order: main.flatMap((id) => [id, ...(bodies[id] ?? [])]),
    main,
    bodies,
    loopOf,
  }
}

// What is wrong with the way loops are wired, in words for the user. A loop's
// body must hang off its "each" output only: nothing from outside the loop
// may connect into it, and it can't hold another loop.
export function checkControlFlow(graph: WorkflowGraph) {
  const issues: { nodeId?: string; message: string }[] = []
  let sorted: string[]
  try {
    sorted = getExecutionOrder(graph)
  } catch {
    // A cycle is reported by the caller.
    return issues
  }
  const reachable = new Set(sorted)
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))
  const typeOf = (node: GraphNode): string => node.data.type

  for (const id of sorted) {
    const loop = nodesById.get(id)!
    if (typeOf(loop) !== "loop") continue
    const title = loop.data.title
    const body = loopBody(graph, id)

    if (body.size === 0) {
      issues.push({
        nodeId: id,
        message: `${title} has nothing to repeat. Connect a step to its "For each" output.`,
      })
      continue
    }

    for (const memberId of sorted) {
      if (!body.has(memberId)) continue
      const member = nodesById.get(memberId)!
      if (typeOf(member) === "loop") {
        issues.push({
          nodeId: memberId,
          message: `${member.data.title} is inside ${title}. A loop inside another loop isn't supported yet.`,
        })
      }
      for (const edge of graph.edges) {
        if (edge.target !== memberId || !reachable.has(edge.source)) continue
        if (body.has(edge.source)) continue
        if (edge.source === id) {
          if (edgeBranch(edge, "loop") === "each") continue
          issues.push({
            nodeId: memberId,
            message: `${member.data.title} is connected to both outputs of ${title}. Steps that repeat go on "For each"; steps that run once afterwards go on "Done".`,
          })
          continue
        }
        issues.push({
          nodeId: memberId,
          message: `${member.data.title} repeats inside ${title}, but ${nodesById.get(edge.source)!.data.title}, which is outside the loop, also connects to it. Remove that connection, or move the step to the loop's "Done" output.`,
        })
      }
    }
  }
  return issues
}

// How a step ended, and for a condition or a loop, the output it took.
export type StepOutcome = { status: StepStatus; branch?: string }

export type GraphIndex = {
  nodesById: Map<string, GraphNode>
  incoming: Map<string, GraphEdge[]>
}

export function indexGraph(graph: WorkflowGraph): GraphIndex {
  const incoming = new Map<string, GraphEdge[]>()
  for (const edge of graph.edges) {
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge])
  }
  return {
    nodesById: new Map(graph.nodes.map((node) => [node.id, node])),
    incoming,
  }
}

// Whether a step should run: at least one connection into it comes from a
// step that succeeded and, for a condition or a loop, leaves from the output
// that was taken. The trigger always runs.
export function isStepLive(
  index: GraphIndex,
  nodeId: string,
  outcomes: ReadonlyMap<string, StepOutcome>
) {
  if (index.nodesById.get(nodeId)?.data.kind === "trigger") return true
  return (index.incoming.get(nodeId) ?? []).some((edge) => {
    const outcome = outcomes.get(edge.source)
    if (outcome?.status !== "success") return false
    const type: string = index.nodesById.get(edge.source)?.data.type ?? ""
    return !BRANCH_HANDLES[type] || edgeBranch(edge, type) === outcome.branch
  })
}

// ---------------------------------------------------------------------------
// Keeping the run log small
// ---------------------------------------------------------------------------

function jsonLength(value: unknown) {
  return JSON.stringify(value)?.length ?? 0
}

function shrink(value: unknown, budget: number): unknown {
  if (jsonLength(value) <= budget) return value
  if (typeof value === "string") {
    return `${value.slice(0, Math.max(0, budget - 3))}…`
  }
  if (Array.isArray(value)) {
    // Whole items while they fit; a first item that is too big is cut.
    const kept: unknown[] = []
    let used = 2
    for (const item of value) {
      const size = jsonLength(item) + 1
      if (used + size > budget) {
        if (kept.length === 0) kept.push(shrink(item, budget - used))
        break
      }
      kept.push(item)
      used += size
    }
    return kept
  }
  if (typeof value === "object" && value !== null) {
    // Small values stay whole; the large ones share what is left.
    const entries = Object.entries(value)
    const overhead = (key: string) => key.length + 4
    const share = Math.floor(budget / Math.max(entries.length, 1))
    const sizes = entries.map(([key, item]) => overhead(key) + jsonLength(item))
    const large = sizes.filter((size) => size > share).length
    const small = sizes
      .filter((size) => size <= share)
      .reduce((sum, size) => sum + size, 0)
    const each = Math.floor((budget - small) / Math.max(large, 1))
    return Object.fromEntries(
      entries.map(([key, item], index) => [
        key,
        sizes[index] > share
          ? shrink(item, Math.max(each - overhead(key), 8))
          : item,
      ])
    )
  }
  return value
}

// A copy of `value` that takes about `maxChars` as JSON: long text is cut
// and long lists keep their first items. For what the run log keeps; steps
// still receive the whole value.
export function compactValue<T>(
  value: T,
  maxChars: number
): { value: T; truncated: boolean } {
  if (jsonLength(value) <= maxChars) return { value, truncated: false }
  return { value: shrink(value, maxChars) as T, truncated: true }
}

function byteSize(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

function compactOutput(
  output: Record<string, unknown> | undefined,
  maxChars: number
) {
  if (!output) return { output, truncated: false }
  const { value, truncated } = compactValue(output, maxChars)
  return { output: value, truncated }
}

// The run state, shortened until it fits in `maxBytes` (run metadata is
// capped at 256KB): step outputs first, then everything but each step's
// status, timing and error.
export function fitRunState(state: RunState, maxBytes: number): RunState {
  if (byteSize(state) <= maxBytes) return state

  for (const limit of [4000, 1000, 250]) {
    const slim: RunState = {
      ...state,
      steps: Object.fromEntries(
        Object.entries(state.steps).map(([id, step]) => {
          const main = compactOutput(step.output, limit)
          return [
            id,
            {
              ...step,
              output: main.output,
              truncated: step.truncated || main.truncated || undefined,
              error: step.error?.slice(0, 2000),
              passes: step.passes?.map((pass) => {
                const cut = compactOutput(pass.output, Math.ceil(limit / 10))
                return {
                  ...pass,
                  output: cut.output,
                  truncated: pass.truncated || cut.truncated || undefined,
                  error: pass.error?.slice(0, 300),
                }
              }),
            },
          ]
        })
      ),
    }
    if (byteSize(slim) <= maxBytes) return slim
  }

  return {
    ...state,
    steps: Object.fromEntries(
      Object.entries(state.steps).map(
        ([id, { status, startedAt, durationMs, error, loop, skipReason }]) => [
          id,
          {
            status,
            startedAt,
            durationMs,
            error: error?.slice(0, 300),
            loop,
            skipReason,
            truncated: true,
          },
        ]
      )
    ),
  }
}

// A step inside a loop as it was in one pass (0 = the first). Without a pass,
// or for the latest one, that is the step itself.
export function stepAtPass(
  step: StepState,
  pass: number | undefined
): StepState {
  const count = step.passes?.length ?? 0
  if (pass === undefined || pass >= count - 1 || pass < 0) return step
  const { loop, passes } = step
  return { ...step.passes![pass], loop, passes }
}
