"use client"

import { useCallback, useEffect, useRef } from "react"
import {
  ConnectionLineType,
  Controls,
  type Connection,
  type Edge,
  type OnConnectEnd,
  Panel,
  ReactFlow,
  useReactFlow,
} from "@xyflow/react"
import { useLiveblocksFlow, Cursors } from "@liveblocks/react-flow"
import {
  useCanRedo,
  useCanUndo,
  useRedo,
  useRoom,
  useUndo,
} from "@liveblocks/react/suspense"
import { AvatarStack } from "@liveblocks/react-ui"
import { LayoutGrid, Redo2, Undo2 } from "lucide-react"
import { toast } from "sonner"

import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { toGraph, wouldCreateCycle } from "@/features/workflows/lib/execution"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import { QuickAddProvider, useQuickAdd } from "./quick-add"
import { StepNode } from "./step-nodes"
import { NODE_SIZE } from "./use-add-node"
import { WorkflowEdge } from "./workflow-edge"

import "@xyflow/react/dist/style.css"
import "@liveblocks/react-ui/styles.css"
import "@liveblocks/react-flow/styles.css"

const nodeTypes = { step: StepNode }
// "avoiding" and untyped edges were saved by older versions; draw them all
// with the same smooth-step edge.
const edgeTypes = {
  default: WorkflowEdge,
  avoiding: WorkflowEdge,
  workflow: WorkflowEdge,
}

const connectionLineStyle = {
  stroke: "var(--primary)",
  strokeWidth: 2,
}

function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  )
}

// Arranges nodes left to right by depth from the trigger (longest path), with
// nodes of the same depth stacked vertically.
function useTidyUp() {
  const { getNodes, getEdges, updateNode, fitView } = useReactFlow<
    StepNodeType,
    Edge
  >()
  const room = useRoom()

  return useCallback(() => {
    const nodes = getNodes()
    const edges = getEdges()
    const depth = new Map<string, number>(nodes.map((n) => [n.id, 0]))

    // Relax edges repeatedly; the graph has no cycles, so this settles.
    for (let i = 0; i < nodes.length; i++) {
      let changed = false
      for (const edge of edges) {
        const next = (depth.get(edge.source) ?? 0) + 1
        if (depth.has(edge.target) && next > depth.get(edge.target)!) {
          depth.set(edge.target, next)
          changed = true
        }
      }
      if (!changed) break
    }

    const columns = new Map<number, StepNodeType[]>()
    for (const node of [...nodes].sort((a, b) => a.position.y - b.position.y)) {
      const column = depth.get(node.id) ?? 0
      columns.set(column, [...(columns.get(column) ?? []), node])
    }

    // Each column starts after the widest step of the one before it.
    const columnX = new Map<number, number>()
    let x = 0
    for (const column of [...columns.keys()].sort((a, b) => a - b)) {
      columnX.set(column, x)
      const widest = Math.max(
        ...columns
          .get(column)!
          .map((node) => node.measured?.width ?? NODE_SIZE.width)
      )
      x += widest + 100
    }
    // One undo step for the whole rearrangement.
    room.batch(() => {
      for (const [column, members] of columns) {
        let y = 0
        for (const node of members) {
          updateNode(node.id, { position: { x: columnX.get(column)!, y } })
          y += (node.measured?.height ?? NODE_SIZE.height) + 48
        }
      }
    })

    window.requestAnimationFrame(() => void fitView({ duration: 300 }))
  }, [fitView, getEdges, getNodes, room, updateNode])
}

function CanvasTools() {
  const undo = useUndo()
  const redo = useRedo()
  const canUndo = useCanUndo()
  const canRedo = useCanRedo()
  const tidyUp = useTidyUp()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return
      const mod = event.metaKey || event.ctrlKey
      if (
        !mod ||
        (event.key.toLowerCase() !== "z" && event.key.toLowerCase() !== "y")
      )
        return
      event.preventDefault()
      if (event.key.toLowerCase() === "y" || event.shiftKey) redo()
      else undo()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [redo, undo])

  const tools = [
    { label: "Undo (⌘Z)", icon: Undo2, onClick: undo, disabled: !canUndo },
    { label: "Redo (⇧⌘Z)", icon: Redo2, onClick: redo, disabled: !canRedo },
    { label: "Tidy up", icon: LayoutGrid, onClick: tidyUp, disabled: false },
  ]

  return (
    <div className="flex items-center gap-0.5 rounded-md border bg-card p-0.5 shadow-sm">
      {tools.map(({ label, icon: Icon, onClick, disabled }) => (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              aria-label={label}
              disabled={disabled}
              onClick={onClick}
            >
              <Icon className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}

type CanvasFlowProps = {
  workflowId: string
  initialGraph: WorkflowGraph
  saveGraph: (workflowId: string, graph: WorkflowGraph) => Promise<void>
}

function Flow({ workflowId, initialGraph, saveGraph }: CanvasFlowProps) {
  const { resolvedTheme } = useTheme()
  const { getNodes, getEdges, getNode, screenToFlowPosition } = useReactFlow<
    StepNodeType,
    Edge
  >()
  const openQuickAdd = useQuickAdd()
  const { nodes, edges, onNodesChange, onEdgesChange, onConnect, onDelete } =
    useLiveblocksFlow<StepNodeType, Edge>({
      suspense: true,
      nodes: { initial: initialGraph.nodes },
      edges: { initial: initialGraph.edges },
    })

  // Debounced autosave; skipped when only UI state (selection, size) changed.
  const lastSaved = useRef(JSON.stringify(toGraph(nodes, edges)))
  useEffect(() => {
    const graph = toGraph(nodes, edges)
    const serialized = JSON.stringify(graph)
    if (serialized === lastSaved.current) return

    const timeout = window.setTimeout(() => {
      lastSaved.current = serialized
      void saveGraph(workflowId, graph)
    }, 500)
    return () => window.clearTimeout(timeout)
  }, [edges, nodes, saveGraph, workflowId])

  // Why a connection would be rejected, or undefined when it's fine.
  const connectionProblem = useCallback(
    (connection: Pick<Connection, "source" | "target">) => {
      const { source, target } = connection
      if (source === target) return "A step can't connect to itself."
      if (getNode(target)?.data.kind === "trigger") {
        return "Nothing can connect into the trigger."
      }
      const currentEdges = getEdges()
      if (
        currentEdges.some((e) => e.source === source && e.target === target)
      ) {
        return "These steps are already connected."
      }
      if (wouldCreateCycle(toGraph(getNodes(), currentEdges), source, target)) {
        return "That connection would create a loop."
      }
      return undefined
    },
    [getEdges, getNode, getNodes]
  )

  const isValidConnection = useCallback(
    (connection: Edge | Connection) => !connectionProblem(connection),
    [connectionProblem]
  )

  // Dropping a line on a node's body connects to it; dropping it on empty
  // canvas opens the menu to add a new connected step there.
  const onConnectEnd: OnConnectEnd = useCallback(
    (event, state) => {
      if (
        state.isValid ||
        !state.fromNode ||
        state.fromHandle?.type !== "source"
      )
        return

      const { clientX, clientY } =
        "changedTouches" in event ? event.changedTouches[0] : event
      const element = document.elementFromPoint(clientX, clientY)
      const source = state.fromNode.id

      const nodeElement = element?.closest(".react-flow__node")
      const target = nodeElement?.getAttribute("data-id")
      if (target) {
        if (target === source) return
        const problem = connectionProblem({ source, target })
        if (problem) {
          toast.error(problem)
          return
        }
        onConnect({ source, target, sourceHandle: null, targetHandle: null })
        return
      }

      if (!element?.closest(".react-flow__pane")) return
      const root = element.closest("[data-quick-add-root]")
      const origin = root?.getBoundingClientRect() ?? { left: 0, top: 0 }
      const flow = screenToFlowPosition({ x: clientX, y: clientY })
      openQuickAdd({
        anchor: { x: clientX - origin.left, y: clientY - origin.top },
        connectFrom: source,
        position: { x: flow.x, y: flow.y - NODE_SIZE.height / 2 },
      })
    },
    [connectionProblem, onConnect, openQuickAdd, screenToFlowPosition]
  )

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={onConnect}
      onConnectEnd={onConnectEnd}
      onDelete={onDelete}
      isValidConnection={isValidConnection}
      connectionRadius={36}
      defaultEdgeOptions={{ type: "workflow" }}
      connectionLineType={ConnectionLineType.SmoothStep}
      connectionLineStyle={connectionLineStyle}
      deleteKeyCode={["Backspace", "Delete"]}
      colorMode={resolvedTheme}
      fitView
      fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
      maxZoom={1.5}
      minZoom={0.2}
    >
      <Controls />
      <Cursors />
      <Panel position="top-center">
        <CanvasTools />
      </Panel>
      <Panel position="top-right">
        <AvatarStack />
      </Panel>
    </ReactFlow>
  )
}

export function CanvasFlow(props: CanvasFlowProps) {
  return (
    <QuickAddProvider className="size-full">
      <Flow {...props} />
    </QuickAddProvider>
  )
}
