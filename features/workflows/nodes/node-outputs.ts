import { runInputOutputs } from "../lib/run-inputs"
import {
  nodeRegistry,
  type NodeOutput,
  type StepNodeData,
} from "./nodes-registery"

// The values a step produces, which later steps can reference. Most come
// straight from the registry; a Start step also outputs the run inputs it
// defines.
export function getNodeOutputs(node: { data: StepNodeData }): NodeOutput[] {
  const outputs: NodeOutput[] = nodeRegistry[node.data.type]?.outputs ?? []
  return node.data.kind === "trigger"
    ? [...outputs, ...runInputOutputs(node.data.values?.inputs)]
    : outputs
}
