// What a public share page is allowed to show. Everything that leaves the
// server for /share/<token> goes through these functions, so they are kept
// pure (no React, SDK or database imports) and unit-tested.

import type { WorkflowRun } from "@/lib/db/schema"
import type { RunState, StepState } from "../workflows/lib/execution.ts"
import type { WorkflowGraph } from "../workflows/nodes/workflow-graph"

// The part of the node registry that decides what is shown.
export type ShareCatalog = Record<
  string,
  { fields: { key: string; secret?: boolean; input?: string }[] }
>

export type PublicNode = {
  id: string
  type: "step"
  position: { x: number; y: number }
  data: {
    type: string
    kind: "trigger" | "action"
    title: string
    // Only the step type's own fields, without the secret ones.
    values: Record<string, string>
    // The fields that have a value which isn't shown.
    hidden: string[]
  }
}

export type PublicEdge = {
  id: string
  source: string
  target: string
  sourceHandle?: string
  targetHandle?: string
}

export type PublicGraph = { nodes: PublicNode[]; edges: PublicEdge[] }

// What replaces a secret that a run's output or error repeats.
export const HIDDEN_TEXT = "[hidden]"

// Shorter secrets aren't searched for: they would match ordinary text.
const MIN_SECRET_LENGTH = 8

// A field whose value never leaves the server: credentials (webhook URLs,
// request headers) and saved logins.
function isPrivateField(field: ShareCatalog[string]["fields"][number]) {
  return field.secret === true || field.input === "login"
}

// Request headers that never carry a credential. Their values ("application/
// json") are common in outputs, and hiding them there would only confuse.
const PLAIN_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "user-agent",
]

function isPlainHeader(name: string) {
  return PLAIN_HEADERS.includes(name.trim().toLowerCase())
}

// The secret strings in a graph, so they can also be removed where a run
// repeats them (an error message that quotes a webhook URL, say). Besides
// each private field's whole value: its lines, the value part of
// "Name: value" lines, and the string values of a JSON object.
export function secretValues(graph: WorkflowGraph, catalog: ShareCatalog) {
  const found = new Set<string>()
  const add = (text: unknown) => {
    if (typeof text !== "string") return
    const trimmed = text.trim()
    // A reference to another step's output isn't a secret itself.
    if (/^\{\{[^{}]+\}\}$/.test(trimmed)) return
    if (trimmed.length >= MIN_SECRET_LENGTH) found.add(trimmed)
  }

  for (const node of graph.nodes) {
    const stored: Record<string, unknown> = node.data.values ?? {}
    for (const field of catalog[node.data.type]?.fields ?? []) {
      const value = stored[field.key]
      if (!isPrivateField(field) || typeof value !== "string") continue

      add(value)
      for (const line of value.split(/\r?\n/)) {
        const colon = line.indexOf(":")
        const name = colon > 0 ? line.slice(0, colon) : ""
        if (isPlainHeader(name)) continue
        add(line)
        // "Authorization: Bearer abc", but not the colon in "https://…".
        if (name && !/^\s*https?$/i.test(name)) {
          const rest = line.slice(colon + 1)
          add(rest)
          add(rest.replace(/^\s*(Bearer|Basic)\s+/i, ""))
        }
      }
      try {
        const parsed: unknown = JSON.parse(value)
        if (typeof parsed === "object" && parsed !== null) {
          for (const [key, item] of Object.entries(parsed)) {
            if (!isPlainHeader(key)) add(item)
          }
        }
      } catch {
        // Not JSON.
      }
    }
  }

  // Longest first, so a secret that contains another is removed whole.
  return [...found].sort((a, b) => b.length - a.length)
}

// Replaces every occurrence of a secret in the strings of a value.
export function scrubSecrets<T>(value: T, secrets: string[]): T {
  if (secrets.length === 0) return value

  const scrub = (item: unknown): unknown => {
    if (typeof item === "string") {
      let text = item
      for (const secret of secrets) text = text.split(secret).join(HIDDEN_TEXT)
      return text
    }
    if (Array.isArray(item)) return item.map(scrub)
    if (typeof item === "object" && item !== null) {
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [key, scrub(entry)])
      )
    }
    return item
  }
  return scrub(value) as T
}

// The graph as the public may see it. Values of secret fields are removed,
// and so is anything in a step's values that isn't one of its declared
// fields. Steps of a type the registry doesn't know keep no values at all.
export function redactGraph(
  graph: WorkflowGraph,
  catalog: ShareCatalog
): PublicGraph {
  const secrets = secretValues(graph, catalog)

  const nodes = graph.nodes.map((node): PublicNode => {
    const fields = catalog[node.data.type]?.fields ?? []
    const stored: Record<string, unknown> = node.data.values ?? {}
    const values: Record<string, string> = {}
    const hidden: string[] = []

    for (const field of fields) {
      const value = stored[field.key]
      if (typeof value !== "string" || !value.trim()) continue
      if (isPrivateField(field)) hidden.push(field.key)
      // A secret pasted into an ordinary field as well is removed there too.
      else values[field.key] = scrubSecrets(value, secrets)
    }

    return {
      id: node.id,
      type: "step",
      position: {
        x: Number(node.position?.x) || 0,
        y: Number(node.position?.y) || 0,
      },
      data: {
        type: String(node.data.type),
        kind: node.data.kind === "trigger" ? "trigger" : "action",
        title: String(node.data.title ?? ""),
        values,
        hidden,
      },
    }
  })

  const known = new Set(nodes.map((node) => node.id))
  const edges = graph.edges
    .filter((edge) => known.has(edge.source) && known.has(edge.target))
    .map((edge): PublicEdge => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    }))

  return { nodes, edges }
}

export type PublicStep = Pick<
  StepState,
  "status" | "durationMs" | "output" | "error" | "hasScreenshot" | "cache"
> & {
  // How many earlier attempts failed before this result.
  retries: number
}

export type PublicRun = {
  status: WorkflowRun["status"]
  startedAt: string
  // The time the steps took, added up.
  durationMs: number
  order: string[]
  steps: Record<string, PublicStep>
  // Why the run failed, when no single step explains it.
  error?: string
  // Whether a session recording can be watched.
  hasReplay: boolean
}

// The run as the public may see it: each step's status, timing, output and
// error. IDs of users, orgs and browser sessions, token counts and costs are
// left out, and so is any secret of the graph that an output or error repeats.
export function redactRun(
  run: Pick<WorkflowRun, "status" | "startedAt" | "state" | "error">,
  hasReplay: boolean,
  secrets: string[] = []
): PublicRun {
  const state: Pick<RunState, "order" | "steps"> = run.state ?? {
    order: [],
    steps: {},
  }
  const order = state.order.filter((id) => state.steps[id])

  const steps: Record<string, PublicStep> = {}
  for (const id of order) {
    const step = state.steps[id]
    steps[id] = {
      status: step.status,
      durationMs: step.durationMs,
      output: scrubSecrets(step.output, secrets),
      error: scrubSecrets(step.error, secrets),
      hasScreenshot: step.hasScreenshot === true,
      cache: step.cache,
      retries: step.retries?.length ?? 0,
    }
  }

  return {
    status: run.status,
    startedAt: new Date(run.startedAt).toISOString(),
    durationMs: order.reduce((sum, id) => sum + (steps[id].durationMs ?? 0), 0),
    order,
    steps,
    ...(run.status === "failed" && run.error
      ? { error: scrubSecrets(run.error, secrets) }
      : {}),
    hasReplay,
  }
}

// A share token as lib/secrets.ts makes them. Anything else can't be one, so
// it is turned away without asking the database.
export function isShareToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(token)
}

// The step whose result is shown first: the one that failed, otherwise the
// last one that finished (not counting the trigger when anything else ran).
export function highlightStepId(run: Pick<PublicRun, "order" | "steps">) {
  const failed = run.order.find((id) => run.steps[id]?.status === "failed")
  if (failed) return failed
  const done = run.order.filter((id) => run.steps[id]?.status === "success")
  return done.length > 1 ? done[done.length - 1] : done[0]
}

// The visitor's address, for rate limiting. Proxies put the original client
// first in X-Forwarded-For.
export function clientIp(headers: Pick<Headers, "get">) {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim()
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown"
}

// The ids of the named handles a step needs so that every edge has something
// to attach to. Edges without a handle id use the step's default handle.
export function handleIds(
  edges: PublicEdge[],
  nodeId: string,
  side: "source" | "target"
) {
  const ids = new Set<string>()
  for (const edge of edges) {
    const id = side === "source" ? edge.sourceHandle : edge.targetHandle
    if (edge[side] === nodeId && id) ids.add(id)
  }
  return [...ids]
}
