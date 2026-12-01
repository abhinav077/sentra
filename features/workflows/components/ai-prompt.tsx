"use client"

import { useCallback, useState, useTransition } from "react"
import {
  type Edge,
  type ReactFlowState,
  useReactFlow,
  useStore,
} from "@xyflow/react"
import { useRoom, useUndo } from "@liveblocks/react/suspense"
import { ArrowUp, Sparkles } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { generateWorkflowAction } from "@/features/workflows/action"
import {
  describeChange,
  sameStructure,
} from "@/features/workflows/lib/ai-workflow"
import { toGraph } from "@/features/workflows/lib/execution"
import {
  estimateNodeHeight,
  layoutColumns,
  NODE_SIZE,
} from "@/features/workflows/lib/layout"
import {
  nodeRegistry,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"

// Replaces what is on the canvas with `next`, as a single undo step. Steps
// that exist in both keep their node; when steps were added, removed or
// rewired, everything is laid out again from left to right (unless keepLayout
// is set, which puts every step exactly where `next` has it).
export function useApplyGraph() {
  const {
    getNodes,
    getEdges,
    addNodes,
    addEdges,
    updateNode,
    updateNodeData,
    deleteElements,
    fitView,
  } = useReactFlow<StepNodeType, Edge>()
  const room = useRoom()

  return useCallback(
    async (next: WorkflowGraph, options?: { keepLayout?: boolean }) => {
      const nodes = getNodes()
      const edges = getEdges()
      const current = new Map(nodes.map((node) => [node.id, node]))
      const nextNodeIds = new Set(next.nodes.map((node) => node.id))
      const nextEdgeIds = new Set(next.edges.map((edge) => edge.id))
      const currentEdgeIds = new Set(edges.map((edge) => edge.id))

      const relayout =
        !options?.keepLayout && !sameStructure(toGraph(nodes, edges), next)
      const positions = relayout
        ? layoutColumns(
            next.nodes.map((node, index) => {
              const before = current.get(node.id)
              return {
                id: node.id,
                // New steps go below the ones already in their column.
                y: before?.position.y ?? 1_000_000 + index,
                width: before?.measured?.width ?? NODE_SIZE.width,
                height:
                  before?.measured?.height ??
                  estimateNodeHeight(
                    nodeRegistry[node.data.type]?.fields.length ?? 0
                  ),
              }
            }),
            next.edges
          )
        : undefined

      // React Flow applies these changes on its next render (and deleting is
      // asynchronous), so room.batch() would close before they happen. Pause
      // the history until the canvas shows the result instead.
      room.history.pause()
      try {
        const removedNodes = nodes.filter((node) => !nextNodeIds.has(node.id))
        const removedEdges = edges.filter((edge) => !nextEdgeIds.has(edge.id))
        if (removedNodes.length > 0 || removedEdges.length > 0) {
          await deleteElements({ nodes: removedNodes, edges: removedEdges })
        }

        const added: StepNodeType[] = []
        for (const node of next.nodes) {
          const position = positions?.get(node.id) ?? node.position
          const before = current.get(node.id)
          if (!before) {
            added.push({ ...node, position, selected: false })
            continue
          }
          if (
            before.position.x !== position.x ||
            before.position.y !== position.y ||
            before.selected
          ) {
            updateNode(node.id, { position, selected: false })
          }
          if (JSON.stringify(before.data) !== JSON.stringify(node.data)) {
            updateNodeData(node.id, node.data, { replace: true })
          }
        }
        if (added.length > 0) addNodes(added)

        const addedEdges = next.edges.filter(
          (edge) => !currentEdgeIds.has(edge.id)
        )
        if (addedEdges.length > 0) addEdges(addedEdges)

        const wanted = JSON.stringify(next.nodes.map((node) => node.data))
        for (let tries = 0; tries < 40; tries++) {
          await new Promise((resolve) => window.setTimeout(resolve, 25))
          const shown = new Map(getNodes().map((node) => [node.id, node.data]))
          if (
            getEdges().length === next.edges.length &&
            shown.size === next.nodes.length &&
            JSON.stringify(next.nodes.map((node) => shown.get(node.id))) ===
              wanted
          ) {
            break
          }
        }
      } finally {
        room.history.resume()
      }

      if (relayout) {
        void fitView({ duration: 300, padding: 0.3, maxZoom: 1 })
      }
    },
    [
      addEdges,
      addNodes,
      deleteElements,
      fitView,
      getEdges,
      getNodes,
      room,
      updateNode,
      updateNodeData,
    ]
  )
}

function selectHasSteps(state: ReactFlowState) {
  return (state.nodes as StepNodeType[]).some(
    (node) => node.data.kind !== "trigger"
  )
}

// The prompt bar at the bottom of the canvas. On an empty workflow it builds
// the steps from a description; on an existing one it edits them.
export function AiPrompt({ workflowId }: { workflowId: string }) {
  const { getNodes, getEdges } = useReactFlow<StepNodeType, Edge>()
  const applyGraph = useApplyGraph()
  const undo = useUndo()
  const hasSteps = useStore(selectHasSteps)
  const [request, setRequest] = useState("")
  const [isWorking, startTransition] = useTransition()

  const submit = () => {
    const text = request.trim()
    if (!text || isWorking) return

    startTransition(async () => {
      try {
        const result = await generateWorkflowAction(
          workflowId,
          text,
          toGraph(getNodes(), getEdges())
        )
        if (!result.ok) {
          toast.error(result.message)
          return
        }

        const { added, changed, removed } = result.change
        if (added + changed + removed === 0) {
          toast.info("Nothing to change", { description: result.note })
          return
        }

        await applyGraph(result.graph)
        setRequest("")
        toast.success(describeChange(result.change), {
          description: result.note,
          duration: 10_000,
          action: { label: "Undo", onClick: undo },
        })
      } catch {
        toast.error("The AI request failed. Try again.")
      }
    })
  }

  return (
    <div className="flex w-[min(34rem,calc(100vw-2rem))] flex-col items-center gap-1.5">
      {isWorking && (
        <p
          role="status"
          className="rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground shadow-sm"
        >
          {hasSteps ? "Working on the change" : "Building the steps"}… this can
          take up to a minute.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        className="flex w-full items-end gap-2 rounded-xl border bg-card p-1.5 pl-3 shadow-md focus-within:border-ring"
      >
        <Sparkles
          className="mb-1.5 size-4 shrink-0 text-violet-500"
          aria-hidden
        />
        <textarea
          value={request}
          onChange={(event) => setRequest(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
          rows={1}
          maxLength={2000}
          disabled={isWorking}
          aria-label={
            hasSteps ? "Edit this workflow with AI" : "Build a workflow with AI"
          }
          placeholder={
            hasSteps
              ? "Ask AI to change this workflow…"
              : "Describe what to automate and AI will build the steps…"
          }
          className="field-sizing-content max-h-32 min-h-7 flex-1 resize-none bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground disabled:opacity-60"
        />
        <Button
          type="submit"
          size="icon-sm"
          disabled={isWorking || !request.trim()}
          aria-label={hasSteps ? "Apply the change" : "Build the workflow"}
        >
          {isWorking ? <Spinner /> : <ArrowUp />}
        </Button>
      </form>
    </div>
  )
}
