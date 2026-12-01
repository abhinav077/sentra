"use client"

import { useState } from "react"

import { type ReactFlowState, useStore } from "@xyflow/react"
import { formatDistanceToNowStrict } from "date-fns"
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleStop,
  CircleX,
  LoaderCircle,
} from "lucide-react"
import { toast } from "sonner"

import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { formatCost, formatTokens } from "@/features/workflows/lib/costs"
import {
  formatDuration,
  type StepState,
} from "@/features/workflows/lib/execution"
import {
  isTable,
  toCsv,
  type TableRow,
} from "@/features/workflows/lib/extract-fields"
import {
  nodeRegistry,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"
import { FixWithAi } from "./fix-with-ai"
import { type RunSummary, useRun } from "./run-context"
import { OutputValue } from "./output-value"
import { RunMediaButton } from "./run-media"

function PanelLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-3 pt-2.5 pb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </p>
  )
}

// Titles/types of the nodes in the run, read from the live canvas so renamed
// or deleted nodes degrade gracefully.
function selectNodeInfo(state: ReactFlowState) {
  return JSON.stringify(
    (state.nodes as StepNodeType[]).map((node) => [
      node.id,
      node.data.type,
      node.data.title,
    ])
  )
}

type NodeInfo = Map<string, { type: keyof typeof nodeRegistry; title: string }>

const RUN_STATUS = {
  running: { icon: LoaderCircle, className: "animate-spin text-blue-500" },
  completed: { icon: CircleCheck, className: "text-emerald-500" },
  failed: { icon: CircleX, className: "text-destructive" },
  stopped: { icon: CircleStop, className: "text-muted-foreground" },
} as const

function runDurationMs(run: RunSummary) {
  return Object.values(run.state?.steps ?? {}).reduce(
    (sum, step) => sum + (step.durationMs ?? 0),
    0
  )
}

function RunRow({
  run,
  selected,
  onSelect,
}: {
  run: RunSummary
  selected: boolean
  onSelect: (id: string) => void
}) {
  const { icon: Icon, className } = RUN_STATUS[run.status]
  const Chevron = selected ? ChevronDown : ChevronRight
  const duration = runDurationMs(run)

  return (
    <button
      type="button"
      onClick={() => onSelect(run.id)}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60",
        selected && "font-medium"
      )}
    >
      <Chevron className="size-3.5 shrink-0 text-muted-foreground" />
      <Icon className={cn("size-4 shrink-0", className)} />
      <span className="truncate">
        Run{" "}
        <span className="text-muted-foreground" suppressHydrationWarning>
          {formatDistanceToNowStrict(new Date(run.startedAt), {
            addSuffix: true,
          })}
        </span>
      </span>
      {(run.trigger === "schedule" || run.trigger === "webhook") && (
        <span
          title={`Started by ${run.trigger === "schedule" ? "its schedule" : "a webhook call"}`}
          className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[0.6875rem] leading-none font-medium text-muted-foreground"
        >
          {run.trigger === "schedule" ? "Schedule" : "Webhook"}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-3 text-xs text-muted-foreground tabular-nums">
        {run.state?.costUsd !== undefined && run.state.costUsd > 0 && (
          <span title="Estimated cost (AI tokens + browser time)">
            {formatCost(run.state.costUsd)}
          </span>
        )}
        {duration > 0 && formatDuration(duration)}
      </span>
    </button>
  )
}

function StepRow({
  nodeId,
  info,
  step,
  selected,
  onSelect,
}: {
  nodeId: string
  info: { type: keyof typeof nodeRegistry; title: string } | undefined
  step: StepState
  selected: boolean
  onSelect: (id: string) => void
}) {
  const def = info ? nodeRegistry[info.type] : undefined
  const Icon = step.status === "running" ? LoaderCircle : def?.icon
  const dimmed = ["pending", "skipped", "stopped"].includes(step.status)

  return (
    <button
      type="button"
      onClick={() => onSelect(nodeId)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md py-1.5 pr-2 pl-8 text-left text-sm transition-colors hover:bg-accent/60",
        selected && "bg-accent"
      )}
    >
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-md",
          def?.accent ?? "bg-muted",
          dimmed && "opacity-40"
        )}
      >
        {Icon && (
          <Icon
            className={cn(
              "size-3.5",
              step.status === "running" && "animate-spin"
            )}
          />
        )}
      </span>
      <span
        className={cn(
          "truncate font-medium",
          dimmed && "text-muted-foreground"
        )}
      >
        {info?.title ?? "Deleted step"}
      </span>
      {step.status === "failed" && (
        <CircleAlert className="size-3.5 shrink-0 text-destructive" />
      )}
      {step.status === "stopped" && (
        <span className="text-xs text-muted-foreground">stopped</span>
      )}
      <StepBadges step={step} />
      <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
        {step.durationMs !== undefined && formatDuration(step.durationMs)}
      </span>
    </button>
  )
}

const CACHE_LABEL = {
  hit: {
    label: "Cached",
    note: "Replayed from the step cache. No AI was used.",
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  healed: {
    label: "Healed",
    note: "The saved action had stopped working, so the AI found the element again and updated the cache.",
    className: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
} as const

// Small labels after a step's name: how the cache was used and how many
// times the step was retried. A first run ("miss") gets no label.
function StepBadges({ step }: { step: StepState }) {
  const cache = step.cache && step.cache !== "miss" && CACHE_LABEL[step.cache]
  const retries = step.retries?.length ?? 0
  if (!cache && retries === 0) return null

  return (
    <span className="flex shrink-0 items-center gap-1">
      {cache && (
        <span
          title={cache.note}
          className={cn(
            "rounded px-1.5 py-0.5 text-[0.6875rem] leading-none font-medium",
            cache.className
          )}
        >
          {cache.label}
        </span>
      )}
      {retries > 0 && (
        <span
          title="Earlier attempts failed and the step was tried again"
          className="rounded bg-muted px-1.5 py-0.5 text-[0.6875rem] leading-none font-medium text-muted-foreground"
        >
          {step.status === "running"
            ? `Attempt ${retries + 1}`
            : `Retried ${retries}×`}
        </span>
      )}
    </span>
  )
}

function OutputView({
  runId,
  nodeId,
  step,
  showRaw,
  canFix,
}: {
  runId: string
  nodeId: string
  step: StepState | undefined
  showRaw: boolean
  // The step still exists on the canvas, so a fix has somewhere to go.
  canFix: boolean
}) {
  if (!step) {
    return (
      <p className="px-3 text-sm text-muted-foreground">
        Select a step to see its output.
      </p>
    )
  }

  const body =
    step.status === "failed" ? (
      <pre className="rounded-md bg-destructive/10 p-3 font-mono text-xs whitespace-pre-wrap text-destructive">
        {step.error ?? "This step failed."}
      </pre>
    ) : step.status === "success" ? (
      <div className="text-sm">
        {showRaw ? (
          <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
            {JSON.stringify(step.output ?? {}, null, 2)}
          </pre>
        ) : (
          <OutputValue value={step.output ?? {}} />
        )}
      </div>
    ) : (
      <p className="text-sm text-muted-foreground">
        {step.status === "running"
          ? step.retries?.length
            ? `Trying again (attempt ${step.retries.length + 1})…`
            : "Running…"
          : step.status === "skipped"
            ? "Skipped because an earlier step failed."
            : step.status === "stopped"
              ? "Stopped before this step finished."
              : "Waiting to run."}
      </p>
    )

  const tokens = step.usage
    ? step.usage.inputTokens + step.usage.outputTokens
    : 0

  return (
    <div className="flex flex-col gap-3 px-3">
      {body}
      {step.status === "failed" && canFix && (
        <FixWithAi key={`${runId}:${nodeId}`} runId={runId} nodeId={nodeId} />
      )}
      {step.retries && step.retries.length > 0 && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {step.retries.map((retry, index) => (
            <p key={index}>
              <span className="font-medium text-foreground">
                Attempt {index + 1} failed
              </span>{" "}
              after {formatDuration(retry.durationMs)}: {retry.error}
            </p>
          ))}
        </div>
      )}
      {step.cache && step.cache !== "miss" && (
        <p className="text-xs text-muted-foreground">
          {CACHE_LABEL[step.cache].note}
        </p>
      )}
      {tokens > 0 && (
        <p className="text-xs text-muted-foreground">
          AI tokens: {formatTokens(step.usage!.inputTokens)} in ·{" "}
          {formatTokens(step.usage!.outputTokens)} out
        </p>
      )}
      {step.hasScreenshot && (
        <a
          href={`/api/runs/${runId}/screenshots/${nodeId}`}
          target="_blank"
          rel="noreferrer"
          title="Open the full-size screenshot"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- served by an auth-checked route */}
          <img
            src={`/api/runs/${runId}/screenshots/${nodeId}`}
            alt="The page after this step"
            className="w-full rounded-md border"
            loading="lazy"
          />
        </a>
      )}
    </div>
  )
}

const headerAction = "pt-1 text-xs text-muted-foreground hover:text-foreground"

// Download and copy for a step whose output holds a table (a typed Extract).
function TableActions({ rows, title }: { rows: TableRow[]; title: string }) {
  const download = () => {
    // The BOM makes Excel read the file as UTF-8.
    const blob = new Blob(["\uFEFF", toCsv(rows)], {
      type: "text/csv;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `${title.replace(/[^\w -]+/g, "").trim() || "extract"}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const copy = () =>
    navigator.clipboard.writeText(JSON.stringify(rows, null, 2)).then(
      () => toast.success(`Copied ${rows.length} rows as JSON`),
      () => toast.error("Unable to copy")
    )

  return (
    <>
      <button type="button" onClick={download} className={headerAction}>
        Download CSV
      </button>
      <button type="button" onClick={copy} className={headerAction}>
        Copy JSON
      </button>
    </>
  )
}

// The step whose output to show when none is picked: the failed one, else
// the one running, else the last one that produced something (Start's output
// is just a timestamp, so it only counts when nothing else ran).
function defaultStepId(order: string[], steps: Record<string, StepState>) {
  const failed = order.find((id) => steps[id]?.status === "failed")
  if (failed) return failed
  const running = order.find((id) => steps[id]?.status === "running")
  if (running) return running
  const done = order.filter((id) => steps[id]?.status === "success")
  return done.length > 1 ? done[done.length - 1] : done[0]
}

function RunSummaryLine({ run }: { run: RunSummary }) {
  const state = run.state
  if (!state) return null
  const usage = state.usage
  const parts = [
    state.browser?.provider === "local" ? "Local Chrome" : "Browserbase",
    state.browserSeconds ? `${state.browserSeconds}s browser` : undefined,
    usage && usage.inputTokens + usage.outputTokens > 0
      ? `${formatTokens(usage.inputTokens + usage.outputTokens)} tokens`
      : undefined,
  ].filter(Boolean)

  return (
    <div className="flex items-center gap-2 py-1 pr-2 pl-8 text-xs text-muted-foreground">
      <span className="truncate">{parts.join(" · ")}</span>
      <span className="ml-auto shrink-0">
        <RunMediaButton run={run} />
      </span>
    </div>
  )
}

export function LogsPanel() {
  const {
    runs,
    run,
    selectRun,
    issues,
    selectedLogId: pickedLogId,
    selectLog,
  } = useRun()
  const [showRaw, setShowRaw] = useState(false)
  const selectedLogId =
    pickedLogId ??
    (run?.state ? defaultStepId(run.state.order, run.state.steps) : undefined)
  const nodeInfo = useStore(selectNodeInfo)
  const infoById: NodeInfo = new Map(
    (JSON.parse(nodeInfo) as [string, keyof typeof nodeRegistry, string][]).map(
      ([id, type, title]) => [id, { type, title }]
    )
  )

  const logs = (
    <div className="flex h-full min-h-0 flex-col">
      <PanelLabel>Runs</PanelLabel>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {issues.length > 0 && (
          <ul className="flex flex-col gap-1 px-1.5 pb-2">
            {issues.map((issue, index) => (
              <li
                key={index}
                className="flex items-start gap-2 text-sm text-destructive"
              >
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                {issue.message}
              </li>
            ))}
          </ul>
        )}
        {runs.length === 0 && issues.length === 0 && (
          <p className="px-1.5 text-sm text-muted-foreground">
            Press Run to execute the workflow. Each run will show up here.
          </p>
        )}
        {runs.map((item) => {
          const selected = item.id === run?.id
          return (
            <div key={item.id} className="border-b last:border-b-0">
              <RunRow run={item} selected={selected} onSelect={selectRun} />
              {selected && (
                <div className="pb-1.5">
                  <RunSummaryLine run={item} />
                  {item.state?.order.map((id) => (
                    <StepRow
                      key={id}
                      nodeId={id}
                      info={infoById.get(id)}
                      step={item.state!.steps[id]}
                      selected={selectedLogId === id}
                      onSelect={selectLog}
                    />
                  ))}
                  {item.status === "failed" && item.error && (
                    <p className="flex items-start gap-2 py-1 pr-2 pl-8 text-xs text-destructive">
                      <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                      Run failed: {item.error}
                    </p>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )

  if (!selectedLogId || !run?.state) {
    return logs
  }

  const selectedStep = run.state.steps[selectedLogId]
  const table =
    selectedStep?.status === "success"
      ? Object.values(selectedStep.output ?? {}).find(isTable)
      : undefined

  return (
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel minSize="12rem">{logs}</ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize="12rem" defaultSize="50%">
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex items-center justify-between pr-3">
            <PanelLabel>
              Output
              {infoById.get(selectedLogId) && (
                <span className="normal-case">
                  {" "}
                  · {infoById.get(selectedLogId)!.title}
                </span>
              )}
            </PanelLabel>
            {selectedStep?.status === "success" && (
              <div className="flex shrink-0 items-center gap-3">
                {table && (
                  <TableActions
                    rows={table}
                    title={infoById.get(selectedLogId)?.title ?? "extract"}
                  />
                )}
                <button
                  type="button"
                  onClick={() => setShowRaw((raw) => !raw)}
                  className={headerAction}
                >
                  {showRaw ? "Readable view" : "Raw JSON"}
                </button>
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-3">
            <OutputView
              runId={run.id}
              nodeId={selectedLogId}
              step={selectedStep}
              showRaw={showRaw}
              canFix={infoById.has(selectedLogId)}
            />
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
