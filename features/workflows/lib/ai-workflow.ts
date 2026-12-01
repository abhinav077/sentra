// Turns a workflow into the short form the AI reads and writes, and turns the
// AI's answer back into a graph, checking it against the node catalog on the
// way. No React, registry or SDK imports: the catalog is passed in, so the
// unit tests can load this file directly.

import type { WorkflowGraph } from "../nodes/workflow-graph"
import {
  findTrigger,
  getAncestors,
  getExecutionOrder,
  getReferences,
} from "./execution.ts"
import {
  parseExtractFields,
  serializeExtractFields,
  type ExtractField,
} from "./extract-fields.ts"
import { runInputOutputs } from "./run-inputs.ts"

type GraphNode = WorkflowGraph["nodes"][number]

// What the AI needs to know about a step type: the registry without icons.
export type CatalogEntry = {
  kind: "trigger" | "action"
  label: string
  description: string
  fields: {
    key: string
    label: string
    required?: boolean
    input?: "fields" | "inputs" | "select" | "login"
    // A select's allowed values.
    options?: string[]
    // A credential (a webhook URL, an API key). The AI never sees its value.
    secret?: boolean
  }[]
  outputs: { key: string; label: string }[]
  // A Condition or a Loop: a step with more than one output. The short form
  // can't say which output a step hangs off, so the AI doesn't build these.
  branches?: boolean
}

export type NodeCatalog = Record<string, CatalogEntry>

// What the AI is shown in place of a secret field's value. Getting it back
// unchanged means "keep the value the step has".
export const SECRET_MASK = "(hidden)"

// True when the workflow has a Condition or a Loop, which the AI can't edit.
export function hasBranches(graph: WorkflowGraph, catalog: NodeCatalog) {
  return graph.nodes.some((node) => catalog[node.data.type]?.branches)
}

// A step as the AI sees it. The trigger isn't listed; it is always "start".
export type ProposedStep = {
  // An existing step's short id (s1, s2, …), or anything else for a new one.
  id: string
  type: string
  title: string
  // The steps that must finish first ("start" for the trigger).
  after: string[]
  values: Record<string, string>
  // A typed Extract's columns.
  fields?: ExtractField[]
}

export const TRIGGER_ID = "start"
export const MAX_AI_STEPS = 25

// The workflow's steps in short form: the ones that will run first, in order,
// then any that aren't connected. `ids` maps each short id to its node id.
export function describeGraph(graph: WorkflowGraph, catalog: NodeCatalog) {
  const trigger = findTrigger(graph)
  let order: string[] = []
  try {
    order = getExecutionOrder(graph)
  } catch {
    // A loop: fall back to the order on the canvas.
  }
  const actions = graph.nodes.filter((node) => node.data.kind !== "trigger")
  const rank = new Map(order.map((id, index) => [id, index]))
  const sorted = [...actions].sort(
    (a, b) =>
      (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER)
  )

  const ids = new Map<string, string>()
  const shortIds = new Map<string, string>()
  if (trigger) {
    ids.set(TRIGGER_ID, trigger.id)
    shortIds.set(trigger.id, TRIGGER_ID)
  }
  sorted.forEach((node, index) => {
    ids.set(`s${index + 1}`, node.id)
    shortIds.set(node.id, `s${index + 1}`)
  })

  const steps: ProposedStep[] = sorted.map((node) => {
    const def = catalog[node.data.type]
    const values: Record<string, string> = {}
    let fields: ExtractField[] | undefined
    for (const field of def?.fields ?? []) {
      const value = node.data.values?.[field.key] ?? ""
      if (field.input === "fields") {
        const parsed = parseExtractFields(value)
        if (parsed.length > 0) fields = parsed
      } else if (value) {
        values[field.key] = field.secret ? SECRET_MASK : value
      }
    }
    return {
      id: shortIds.get(node.id)!,
      type: node.data.type,
      title: node.data.title,
      after: graph.edges
        .filter((edge) => edge.target === node.id && shortIds.has(edge.source))
        .map((edge) => shortIds.get(edge.source)!),
      values,
      ...(fields ? { fields } : {}),
    }
  })

  return { steps, ids }
}

function cleanTitle(title: string) {
  // Braces and dots would break {{Title.key}} references.
  return title.replace(/[{}.]/g, "").replace(/\s+/g, " ").trim().slice(0, 60)
}

export type GraphChange = { added: number; changed: number; removed: number }

// Builds the graph the AI proposed on top of the current one. Steps that keep
// their short id keep their node (and its position and step cache). Returns
// what is wrong with the proposal in words the AI can act on; the graph is
// only usable when there are no issues.
export function buildGraph({
  steps,
  catalog,
  current,
  newId,
}: {
  steps: ProposedStep[]
  catalog: NodeCatalog
  current: WorkflowGraph
  newId: () => string
}): { graph: WorkflowGraph; issues: string[]; change: GraphChange } {
  const issues: string[] = []
  const { ids } = describeGraph(current, catalog)
  const currentById = new Map(current.nodes.map((node) => [node.id, node]))

  const trigger: GraphNode = findTrigger(current) ?? {
    id: TRIGGER_ID,
    type: "step",
    position: { x: 0, y: 0 },
    data: { type: "start", kind: "trigger", title: "Start", values: {} },
  }

  if (steps.length === 0) issues.push("The workflow needs at least one step.")
  if (steps.length > MAX_AI_STEPS) {
    issues.push(`A workflow can have at most ${MAX_AI_STEPS} steps.`)
  }

  const actionTypes = Object.keys(catalog).filter(
    (type) => catalog[type].kind === "action" && !catalog[type].branches
  )
  const nodeIdByStepId = new Map<string, string>([[TRIGGER_ID, trigger.id]])
  const titles = new Set<string>([trigger.data.title])
  const nodes: GraphNode[] = [trigger]
  const built: { step: ProposedStep; node: GraphNode }[] = []

  for (const [index, step] of steps.slice(0, MAX_AI_STEPS).entries()) {
    const def = catalog[step.type]
    const name = cleanTitle(step.title ?? "") || `step ${index + 1}`
    if (!def || def.kind !== "action" || def.branches) {
      issues.push(
        `"${name}": "${step.type}" is not a step type. Use one of: ${actionTypes.join(", ")}.`
      )
      continue
    }

    const stepId = step.id?.trim() || `new-${index + 1}`
    if (nodeIdByStepId.has(stepId)) {
      issues.push(`Two steps share the id "${stepId}". Ids must be unique.`)
      continue
    }

    const title = cleanTitle(step.title ?? "") || `${def.label} ${index + 1}`
    if (titles.has(title)) {
      issues.push(
        `Two steps are called "${title}". Give every step its own title.`
      )
    }
    titles.add(title)

    const existingId = ids.get(stepId)
    const existing = existingId ? currentById.get(existingId) : undefined
    const kept =
      existing?.data.type === step.type ? (existing.data.values ?? {}) : {}

    const values: Record<string, string> = {}
    for (const field of def.fields) {
      let value =
        field.input === "fields"
          ? serializeExtractFields(
              parseExtractFields(JSON.stringify(step.fields ?? []))
            )
          : String(step.values?.[field.key] ?? "").trim()
      // The AI was shown a mask instead of the secret; the step keeps what
      // it had.
      if (field.secret && value === SECRET_MASK) value = kept[field.key] ?? ""
      if (field.options && value && !field.options.includes(value)) {
        issues.push(
          `"${title}": ${field.key} must be one of ${field.options.join(", ")}, not "${value}".`
        )
        continue
      }
      if (value) values[field.key] = value
      else if (field.required) {
        issues.push(`"${title}": ${field.label} (${field.key}) is required.`)
      }
    }

    const node: GraphNode = {
      id: existing?.id ?? newId(),
      type: "step",
      position: existing?.position ?? { x: 0, y: 0 },
      data: {
        type: step.type as GraphNode["data"]["type"],
        kind: "action",
        title,
        values,
      },
    }
    nodeIdByStepId.set(stepId, node.id)
    nodes.push(node)
    built.push({ step, node })
  }

  const currentEdges = new Map(
    current.edges.map((edge) => [`${edge.source}->${edge.target}`, edge])
  )
  const edges: WorkflowGraph["edges"] = []
  const linked = new Set<string>()
  built.forEach(({ step, node }, index) => {
    // A step that names nothing runs after the one listed before it.
    const after = step.after?.length
      ? step.after
      : [index === 0 ? TRIGGER_ID : built[index - 1].step.id]
    for (const stepId of after) {
      const source = nodeIdByStepId.get(stepId.trim())
      if (!source) {
        issues.push(
          `"${node.data.title}" runs after "${stepId}", which is not a step id.`
        )
        continue
      }
      if (source === node.id) {
        issues.push(`"${node.data.title}" can't run after itself.`)
        continue
      }
      const key = `${source}->${node.id}`
      if (linked.has(key)) continue
      linked.add(key)
      edges.push(
        currentEdges.get(key) ?? {
          id: key,
          source,
          target: node.id,
          type: "workflow",
        }
      )
    }
  })

  const graph: WorkflowGraph = { nodes, edges }

  let hasLoop = false
  try {
    // Steps that only depend on each other are never reached from the trigger.
    const reached = new Set(getExecutionOrder(graph))
    for (const { node } of built) {
      if (!reached.has(node.id)) {
        issues.push(
          `"${node.data.title}" never runs: following "after" back from it doesn't lead to "${TRIGGER_ID}".`
        )
      }
    }
  } catch {
    hasLoop = true
    issues.push(
      'The steps form a loop through "after". A step can only run after earlier steps.'
    )
  }

  // Every {{Title.key}} must point at an output of a step that runs earlier.
  if (!hasLoop) {
    const byId = new Map(nodes.map((node) => [node.id, node]))
    for (const { node } of built) {
      const upstream = new Map(
        getAncestors(graph, node.id).map((id) => {
          const ancestor = byId.get(id)!
          return [ancestor.data.title, ancestor] as const
        })
      )
      const reported = new Set<string>()
      for (const value of Object.values(node.data.values)) {
        for (const { title, key } of getReferences(value)) {
          const reference = `{{${title}.${key}}}`
          if (reported.has(reference)) continue
          const source = upstream.get(title)
          const outputs = source
            ? [
                ...(catalog[source.data.type]?.outputs ?? []),
                // The Start step's run inputs are outputs too.
                ...(source.data.kind === "trigger"
                  ? runInputOutputs(source.data.values?.inputs)
                  : []),
              ]
            : []
          if (!source) {
            issues.push(
              `"${node.data.title}" uses ${reference}, but no step called "${title}" runs before it.`
            )
          } else if (!outputs.some((output) => output.key === key)) {
            issues.push(
              `"${node.data.title}" uses ${reference}, but "${title}" has no output "${key}". Its outputs are: ${outputs.map((output) => output.key).join(", ") || "none"}.`
            )
          } else continue
          reported.add(reference)
        }
      }
    }
  }

  const keptIds = new Set(nodes.map((node) => node.id))
  const change: GraphChange = {
    added: nodes.filter((node) => !currentById.has(node.id)).length,
    changed: nodes.filter((node) => {
      const before = currentById.get(node.id)
      return before && JSON.stringify(before.data) !== JSON.stringify(node.data)
    }).length,
    removed: current.nodes.filter((node) => !keptIds.has(node.id)).length,
  }
  // The trigger counts as a step when the canvas had none.
  if (!findTrigger(current)) change.added -= 1

  return { graph, issues, change }
}

// True when two graphs have the same steps wired the same way (so there is
// nothing to lay out again).
export function sameStructure(a: WorkflowGraph, b: WorkflowGraph) {
  const key = (graph: WorkflowGraph) =>
    JSON.stringify([
      graph.nodes.map((node) => node.id).sort(),
      graph.edges.map((edge) => `${edge.source}->${edge.target}`).sort(),
    ])
  return key(a) === key(b)
}

// "Added 3 steps, changed 1 and removed 2."
export function describeChange({ added, changed, removed }: GraphChange) {
  const steps = (count: number) => `${count} step${count === 1 ? "" : "s"}`
  const parts = [
    added > 0 ? `added ${steps(added)}` : "",
    changed > 0 ? `changed ${added > 0 ? changed : steps(changed)}` : "",
    removed > 0
      ? `removed ${added > 0 || changed > 0 ? removed : steps(removed)}`
      : "",
  ].filter(Boolean)
  if (parts.length === 0) return "Nothing changed."
  const text =
    parts.length > 1
      ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
      : parts[0]
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
}
