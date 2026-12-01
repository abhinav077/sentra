"use client"

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useTransition,
} from "react"
import { useBroadcastEvent, useEventListener } from "@liveblocks/react/suspense"
import { useRealtimeRun } from "@trigger.dev/react-hooks"
import {
  type Edge,
  type ReactFlowState,
  useReactFlow,
  useStore,
} from "@xyflow/react"
import { toast } from "sonner"

import { cancelRunAction, runWorkflowAction } from "@/features/workflows/action"
import type { RunState, StepState } from "@/features/workflows/lib/execution"
import type { ValidationIssue } from "@/features/workflows/lib/validate"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import type { runWorkflowTask } from "@/src/trigger/run-workflow"

type ActiveRun = { runId: string; publicAccessToken: string }

type RunContextValue = {
  isStarting: boolean
  isRunning: boolean
  runState: RunState | undefined
  runStatus: string | undefined
  runError: string | undefined
  issues: ValidationIssue[]
  getStep: (nodeId: string) => StepState | undefined
  hasIssue: (nodeId: string) => boolean
  selectedLogId: string | undefined
  selectLog: (nodeId: string | undefined) => void
  start: () => void
  stop: () => void
}

const RunContext = createContext<RunContextValue | null>(null)

const FINISHED = new Set([
  "COMPLETED",
  "CANCELED",
  "FAILED",
  "CRASHED",
  "SYSTEM_FAILURE",
  "EXPIRED",
  "TIMED_OUT",
])

// Strip React Flow's UI-only fields (selected, measured, ...) before sending.
function toGraph(nodes: StepNodeType[], edges: Edge[]): WorkflowGraph {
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
      type: "avoiding",
    })),
  }
}

function selectGraphKey(state: ReactFlowState) {
  const nodes = state.nodes as StepNodeType[]
  return JSON.stringify([
    nodes.map((node) => [node.id, node.data.values]),
    state.edges.map((edge) => [edge.source, edge.target]),
  ])
}

export function RunProvider({
  workflowId,
  children,
}: {
  workflowId: string
  children: React.ReactNode
}) {
  const { getNodes, getEdges } = useReactFlow<StepNodeType, Edge>()
  const broadcast = useBroadcastEvent()
  const [active, setActive] = useState<ActiveRun>()
  const [issues, setIssues] = useState<ValidationIssue[]>([])

  // Validation errors describe the graph as it was when Run was pressed, so
  // drop them as soon as the user edits values or wiring.
  const graphKey = useStore(selectGraphKey)
  const [prevGraphKey, setPrevGraphKey] = useState(graphKey)
  if (graphKey !== prevGraphKey) {
    setPrevGraphKey(graphKey)
    if (issues.length > 0) setIssues([])
  }
  const [selectedLogId, selectLog] = useState<string>()
  const [isStarting, startTransition] = useTransition()

  // Collaborators who start a run share it with the room.
  useEventListener(({ event }) => {
    if (event.type === "run-started") {
      setIssues([])
      selectLog(undefined)
      setActive({
        runId: event.runId,
        publicAccessToken: event.publicAccessToken,
      })
    }
  })

  const { run, error } = useRealtimeRun<typeof runWorkflowTask>(active?.runId, {
    accessToken: active?.publicAccessToken,
    enabled: !!active,
    skipColumns: ["payload"],
  })

  const runState = run?.metadata?.run as RunState | undefined
  const runStatus = run?.status
  const isRunning = !!active && (!runStatus || !FINISHED.has(runStatus))
  const runError =
    error?.message ??
    (runStatus && FINISHED.has(runStatus) && runStatus !== "COMPLETED"
      ? (run?.error?.message ?? runStatus.toLowerCase().replace("_", " "))
      : undefined)

  const start = useCallback(() => {
    startTransition(async () => {
      try {
        const result = await runWorkflowAction(
          workflowId,
          toGraph(getNodes(), getEdges())
        )

        if (!result.ok) {
          setIssues(result.issues)
          toast.error("Workflow can't run yet", {
            description: result.issues[0]?.message,
          })
          return
        }

        const next = {
          runId: result.runId,
          publicAccessToken: result.publicAccessToken,
        }
        setIssues([])
        selectLog(undefined)
        setActive(next)
        broadcast({ type: "run-started", ...next })
      } catch {
        toast.error("Unable to start the workflow")
      }
    })
  }, [broadcast, getEdges, getNodes, workflowId])

  const stop = useCallback(() => {
    if (!active) return
    cancelRunAction(active.runId).catch(() =>
      toast.error("Unable to stop the run")
    )
  }, [active])

  const value = useMemo<RunContextValue>(() => {
    const issueIds = new Set(issues.map((issue) => issue.nodeId))
    return {
      isStarting,
      isRunning,
      runState,
      runStatus,
      runError,
      issues,
      getStep: (nodeId) => runState?.steps[nodeId],
      hasIssue: (nodeId) => issueIds.has(nodeId),
      selectedLogId,
      selectLog,
      start,
      stop,
    }
  }, [
    isRunning,
    isStarting,
    issues,
    runError,
    runState,
    runStatus,
    selectedLogId,
    start,
    stop,
  ])

  return <RunContext.Provider value={value}>{children}</RunContext.Provider>
}

export function useRun() {
  const context = useContext(RunContext)
  if (!context) throw new Error("useRun must be used inside <RunProvider>")
  return context
}
