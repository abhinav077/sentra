"use client"

import { useCallback } from "react"
import { type Edge, useReactFlow, useStoreApi } from "@xyflow/react"
import { useRoom } from "@liveblocks/react/suspense"
import { toast } from "sonner"

import { BRANCH_HANDLES, freeBranch } from "@/features/workflows/lib/execution"
import { NODE_SIZE } from "@/features/workflows/lib/layout"
import {
  nodeRegistry,
  type NodeDefinition,
  type NodeType,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"

export { NODE_SIZE }
const GAP = { x: 80, y: 40 }

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// "Open URL 1", "Open URL 2", ... one past the highest number already used by
// this type, so titles stay unique even after nodes are deleted.
export function nextTitle(
  label: string,
  type: NodeType,
  nodes: StepNodeType[]
) {
  const pattern = new RegExp(`^${escapeRegExp(label)}(?: (\\d+))?$`)
  const highest = nodes
    .filter((node) => node.data.type === type)
    .reduce((max, node) => {
      const match = node.data.title.match(pattern)
      if (!match) return max
      return Math.max(max, match[1] ? Number(match[1]) : 1)
    }, 0)
  return `${label} ${highest + 1}`
}

function size(node: StepNodeType) {
  return {
    width: node.measured?.width ?? node.width ?? NODE_SIZE.width,
    height: node.measured?.height ?? node.height ?? NODE_SIZE.height,
  }
}

// Moves a proposed position down until the new node doesn't overlap any
// existing one.
export function findFreePosition(
  start: { x: number; y: number },
  nodes: StepNodeType[]
) {
  const position = { ...start }
  const overlaps = () =>
    nodes.some((node) => {
      const { width, height } = size(node)
      return (
        position.x < node.position.x + width + GAP.y / 2 &&
        position.x + NODE_SIZE.width + GAP.y / 2 > node.position.x &&
        position.y < node.position.y + height + GAP.y / 2 &&
        position.y + NODE_SIZE.height + GAP.y / 2 > node.position.y
      )
    })

  for (let i = 0; i < 50 && overlaps(); i++) {
    position.y += NODE_SIZE.height / 2
  }
  return position
}

type AddNodeOptions = {
  // Connect this existing node's output to the new node, and place the new
  // node to its right.
  connectFrom?: string
  // Which output of a Condition or a Loop to connect from ("true", "done",
  // …). Without it, the first one that nothing is connected to yet.
  sourceHandle?: string
  // Flow-space position for the new node's top-left corner.
  position?: { x: number; y: number }
}

// Adds a node of the given type. Without options it lands in a free spot near
// the middle of the view.
export function useAddNode() {
  const { getNodes, getNode, getEdges, addNodes, addEdges } = useReactFlow<
    StepNodeType,
    Edge
  >()
  const store = useStoreApi<StepNodeType, Edge>()
  const room = useRoom()

  return useCallback(
    (type: NodeType, options: AddNodeOptions = {}) =>
      // One undo step for the node and its connecting edge.
      room.batch(() => {
        const def: NodeDefinition = nodeRegistry[type]
        const nodes = getNodes()

        if (
          def.kind === "trigger" &&
          nodes.some((n) => n.data.kind === "trigger")
        ) {
          toast.error("A workflow can only have one trigger", {
            description: "Remove the existing trigger to add a different one.",
          })
          return undefined
        }

        let start = options.position
        const from = options.connectFrom
          ? getNode(options.connectFrom)
          : undefined

        // The output of a Condition or a Loop the new step connects from.
        const branches = from ? BRANCH_HANDLES[from.data.type] : undefined
        const sourceHandle =
          from && branches
            ? options.sourceHandle && branches.includes(options.sourceHandle)
              ? options.sourceHandle
              : freeBranch(getEdges(), from.id, from.data.type)
            : undefined

        if (!start && from) {
          start = {
            x: from.position.x + size(from).width + GAP.x,
            // A step on a later output starts lower, so the two paths of a
            // branch don't land on top of each other.
            y:
              from.position.y +
              Math.max(branches?.indexOf(sourceHandle ?? "") ?? 0, 0) *
                (NODE_SIZE.height + GAP.y),
          }
        }

        if (!start) {
          // Centre of the canvas pane, converted from screen to flow space.
          const { width, height, transform } = store.getState()
          const [tx, ty, zoom] = transform
          start = {
            x: (width / 2 - tx) / zoom - NODE_SIZE.width / 2,
            y: (height / 2 - ty) / zoom - NODE_SIZE.height / 2,
          }
        }

        const id = crypto.randomUUID()
        addNodes({
          id,
          type: "step",
          position: findFreePosition(start, nodes),
          selected: false,
          data: {
            type,
            kind: def.kind,
            // There is only ever one trigger, so it needs no number.
            title:
              def.kind === "trigger"
                ? def.label
                : nextTitle(def.label, type, nodes),
            values: {},
          },
        })

        if (from && def.kind !== "trigger") {
          addEdges({
            id: `${from.id}->${id}`,
            source: from.id,
            target: id,
            ...(sourceHandle ? { sourceHandle } : {}),
            type: "workflow",
          })
        }

        return id
      }),
    [addEdges, addNodes, getEdges, getNode, getNodes, room, store]
  )
}
