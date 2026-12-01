"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react"
import { useRealtimeRunsWithTag } from "@trigger.dev/react-hooks"
import {
  type Edge,
  type ReactFlowState,
  useReactFlow,
  useStore,
} from "@xyflow/react"
import { toast } from "sonner"

import { showRunLimit } from "@/features/billing/components/limit-toast"
import {
  cancelRunAction,
  getFinishedRunAction,
  runWorkflowAction,
} from "@/features/workflows/action"
import {
  markStopped,
  toGraph,
  type RunInputs,
  type RunState,
  type RunTrigger,
  type StepState,
} from "@/features/workflows/lib/execution"
import {
  findRunInputs,
  type RunInput,
} from "@/features/workflows/lib/run-inputs"
import type { ValidationIssue } from "@/features/workflows/lib/validate"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import type { WorkflowRun, WorkflowRunStatus } from "@/lib/db/schema"
import type { runWorkflowTask } from "@/src/trigger/run-workflow"
import { RunInputsDialog } from "./run-inputs-dialog"

// A run as the history list shows it. Finished runs come from the database;
// recent and live ones from Trigger.dev Realtime.
export type RunSummary = Pick<
  WorkflowRun,
  "id" | "status" | "state" | "error" | "startedAt"
> &
  // What started the run. Unset means by hand.
  Partial<Pick<WorkflowRun, "trigger">>

type RunContextValue = {
  workflowId: string
  runs: RunSummary[]
  // The run the canvas and Output show: the one the user picked, otherwise
  // the newest.
  run: RunSummary | undefined
  selectRun: (runId: string) => void
  isStarting: boolean
  isRunning: boolean
  issues: ValidationIssue[]
  getStep: (nodeId: string) => StepState | undefined
  hasIssue: (nodeId: string) => boolean
  selectedLogId: string | undefined
  selectLog: (nodeId: string | undefined) => void
  // Runs the workflow as it is on the canvas, or the given graph (for a
  // change that hasn't reached the canvas yet). When the Start step defines
  // inputs, a dialog asks for them first.
  start: (graph?: WorkflowGraph) => void
  stop: () => void
}

const RunContext = createContext<RunContextValue | null>(null)

// Trigger.dev run statuses → ours.
function toStatus(triggerStatus: string): WorkflowRunStatus {
  switch (triggerStatus) {
    case "COMPLETED":
      return "completed"
    case "CANCELED":
      return "stopped"
    case "FAILED":
    case "CRASHED":
    case "SYSTEM_FAILURE":
    case "EXPIRED":
    case "TIMED_OUT":
      return "failed"
    default:
      return "running"
  }
}

// A live run's trigger, from the "trigger:<what>" tag it was started with.
function triggerFromTags(tags: string[] | undefined): RunTrigger | undefined {
  if (tags?.includes("trigger:schedule")) return "schedule"
  if (tags?.includes("trigger:webhook")) return "webhook"
  return undefined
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
  accessToken,
  initialRuns,
  children,
}: {
  workflowId: string
  // Reads every run tagged with this workflow (minted on the page and
  // streamed in, so the page doesn't wait for it).
  accessToken: Promise<string>
  initialRuns: RunSummary[]
  children: React.ReactNode
}) {
  const { getNodes, getEdges } = useReactFlow<StepNodeType, Edge>()
  const [issues, setIssues] = useState<ValidationIssue[]>([])
  const [pickedRunId, setPickedRunId] = useState<string>()
  const [selectedLogId, selectLog] = useState<string>()
  const [isStarting, startTransition] = useTransition()

  // Validation errors describe the graph as it was when Run was pressed, so
  // drop them as soon as the user edits values or wiring.
  const graphKey = useStore(selectGraphKey)
  const [prevGraphKey, setPrevGraphKey] = useState(graphKey)
  if (graphKey !== prevGraphKey) {
    setPrevGraphKey(graphKey)
    if (issues.length > 0) setIssues([])
  }

  const [token, setToken] = useState<string>()
  useEffect(() => {
    let cancelled = false
    // React hands over a thenable whose then() isn't chainable; adopt it.
    Promise.resolve(accessToken)
      .then((value) => {
        if (!cancelled) setToken(value)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [accessToken])

  // Every run of this workflow from the last day, live, including ones
  // started by collaborators. Older runs come from the database.
  const { runs: liveRuns } = useRealtimeRunsWithTag<typeof runWorkflowTask>(
    `workflow:${workflowId}`,
    {
      accessToken: token,
      enabled: !!token,
      createdAt: "1d",
      skipColumns: ["payload", "output"],
    }
  )

  // Runs that finished while this page was open, as saved in the database.
  // Realtime can miss a run's last metadata update (it would leave a finished
  // run showing a step as still running), so the saved row is what we show.
  const [finishedRuns, setFinishedRuns] = useState<RunSummary[]>([])
  const seenRunning = useRef(new Set<string>())
  const requested = useRef(new Set<string>())
  useEffect(() => {
    // The row is saved just before the run ends; a stopped run saves it a
    // moment after, so try a few times.
    const load = async (runId: string, triesLeft: number) => {
      const saved = await getFinishedRunAction(runId).catch(() => null)
      if (saved) setFinishedRuns((runs) => [...runs, saved])
      else if (triesLeft > 0) setTimeout(() => load(runId, triesLeft - 1), 2000)
    }
    for (const live of liveRuns) {
      if (toStatus(live.status) === "running") {
        seenRunning.current.add(live.id)
      } else if (
        seenRunning.current.has(live.id) &&
        !requested.current.has(live.id)
      ) {
        requested.current.add(live.id)
        void load(live.id, 3)
      }
    }
  }, [liveRuns])

  const runs = useMemo(() => {
    const byId = new Map<string, RunSummary>(
      [...initialRuns, ...finishedRuns].map((run) => [run.id, run])
    )
    for (const live of liveRuns) {
      const stored = byId.get(live.id)
      const status = toStatus(live.status)
      // A finished run's database row is final; prefer it.
      if (stored && stored.status !== "running") continue
      let state = live.metadata?.run as RunState | undefined
      if (state && status === "stopped") state = markStopped(state)
      byId.set(live.id, {
        id: live.id,
        status,
        state: state ?? stored?.state ?? null,
        error:
          status === "failed"
            ? (live.error?.message ?? live.status.toLowerCase())
            : null,
        startedAt: live.createdAt,
        trigger: stored?.trigger ?? triggerFromTags(live.tags),
      })
    }
    return [...byId.values()].sort(
      (a, b) => +new Date(b.startedAt) - +new Date(a.startedAt)
    )
  }, [initialRuns, finishedRuns, liveRuns])

  const run = runs.find((r) => r.id === pickedRunId) ?? runs[0]
  const runningRun = runs.find((r) => r.status === "running")
  const isRunning = !!runningRun

  const selectRun = useCallback((runId: string) => {
    setPickedRunId(runId)
    selectLog(undefined)
  }, [])

  const launch = useCallback(
    (graph: WorkflowGraph, inputs?: RunInputs) => {
      startTransition(async () => {
        try {
          const result = await runWorkflowAction(workflowId, graph, inputs)

          if (!result.ok) {
            setIssues(result.issues)
            if (result.limit) {
              // Stopped by the plan or a rate limit, not by the workflow.
              showRunLimit(result.issues[0]?.message, result.upgrade)
            } else {
              toast.error("Workflow can't run yet", {
                description: result.issues[0]?.message,
              })
            }
            return
          }

          // Follow the newest run (this one, once Realtime delivers it).
          setIssues([])
          setPickedRunId(undefined)
          selectLog(undefined)
        } catch {
          toast.error("Unable to start the workflow")
        }
      })
    },
    [workflowId]
  )

  // The run waiting for its inputs: the dialog is open while this is set.
  const [asking, setAsking] = useState<{
    graph: WorkflowGraph
    inputs: RunInput[]
  }>()

  const start = useCallback(
    (graph?: WorkflowGraph) => {
      const target = graph ?? toGraph(getNodes(), getEdges())
      const inputs = findRunInputs(target)
      if (inputs.length > 0) setAsking({ graph: target, inputs })
      else launch(target)
    },
    [getEdges, getNodes, launch]
  )

  const stop = useCallback(() => {
    if (!runningRun) return
    cancelRunAction(runningRun.id).catch(() =>
      toast.error("Unable to stop the run")
    )
  }, [runningRun])

  const value = useMemo<RunContextValue>(() => {
    const issueIds = new Set(issues.map((issue) => issue.nodeId))
    return {
      workflowId,
      runs,
      run,
      selectRun,
      isStarting,
      isRunning,
      issues,
      getStep: (nodeId) => run?.state?.steps[nodeId],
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
    run,
    runs,
    selectRun,
    selectedLogId,
    start,
    stop,
    workflowId,
  ])

  return (
    <RunContext.Provider value={value}>
      {children}
      <RunInputsDialog
        inputs={asking?.inputs}
        onClose={() => setAsking(undefined)}
        onRun={(values) => {
          if (asking) launch(asking.graph, values)
          setAsking(undefined)
        }}
      />
    </RunContext.Provider>
  )
}

export function useRun() {
  const context = useContext(RunContext)
  if (!context) throw new Error("useRun must be used inside <RunProvider>")
  return context
}
