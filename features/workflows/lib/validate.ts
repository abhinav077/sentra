import { nodeRegistry, type NodeDefinition } from "../nodes/nodes-registery"
import type { WorkflowGraph } from "../nodes/workflow-graph"
import { checkControlFlow, findTrigger, getExecutionOrder } from "./execution"

export type ValidationIssue = {
  nodeId?: string
  message: string
}

// Checks a graph is runnable: one trigger, at least one connected action, no
// connections that go in a circle, Loop steps wired so their body is clear,
// and every required field filled in on the nodes that will run.
export function validateWorkflow(graph: WorkflowGraph): ValidationIssue[] {
  const triggers = graph.nodes.filter((node) => node.data.kind === "trigger")
  if (triggers.length === 0) {
    return [{ message: "Add a Start trigger to run this workflow." }]
  }
  if (triggers.length > 1) {
    return [{ message: "A workflow can only have one trigger." }]
  }

  let order: string[]
  try {
    order = getExecutionOrder(graph)
  } catch (error) {
    return [{ message: (error as Error).message }]
  }

  const trigger = findTrigger(graph)!
  if (order.filter((id) => id !== trigger.id).length === 0) {
    return [
      {
        nodeId: trigger.id,
        message: "Connect at least one action to the Start trigger.",
      },
    ]
  }

  const issues: ValidationIssue[] = checkControlFlow(graph)
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))

  for (const id of order) {
    const node = nodesById.get(id)
    if (!node) continue
    const def: NodeDefinition | undefined = nodeRegistry[node.data.type]
    if (!def) {
      issues.push({ nodeId: id, message: `Unknown node "${node.data.title}".` })
      continue
    }
    for (const field of def.fields) {
      if (field.required && !node.data.values?.[field.key]?.trim()) {
        issues.push({
          nodeId: id,
          message: `${node.data.title}: ${field.label} is required.`,
        })
      }
    }
  }

  return issues
}
