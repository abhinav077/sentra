"use client"

import { type ReactFlowState, useStore } from "@xyflow/react"
import { CircleAlert, LoaderCircle } from "lucide-react"

import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import {
  formatDuration,
  type StepState,
} from "@/features/workflows/lib/execution"
import {
  nodeRegistry,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"
import { useRun } from "./run-context"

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

function LogRow({
  nodeId,
  type,
  title,
  step,
  selected,
  onSelect,
}: {
  nodeId: string
  type: keyof typeof nodeRegistry | undefined
  title: string
  step: StepState
  selected: boolean
  onSelect: (id: string) => void
}) {
  const def = type ? nodeRegistry[type] : undefined
  const Icon = step.status === "running" ? LoaderCircle : def?.icon
  const dimmed = step.status === "pending" || step.status === "skipped"

  return (
    <button
      type="button"
      onClick={() => onSelect(nodeId)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60",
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
        {title}
      </span>
      {step.status === "failed" && (
        <CircleAlert className="size-3.5 shrink-0 text-destructive" />
      )}
      <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
        {step.durationMs !== undefined && formatDuration(step.durationMs)}
      </span>
    </button>
  )
}

function OutputView({ step }: { step: StepState | undefined }) {
  if (!step) {
    return (
      <p className="px-3 text-sm text-muted-foreground">
        Select a step to see its output.
      </p>
    )
  }

  if (step.status === "failed") {
    return (
      <pre className="mx-3 rounded-md bg-destructive/10 p-3 font-mono text-xs whitespace-pre-wrap text-destructive">
        {step.error ?? "This step failed."}
      </pre>
    )
  }

  if (step.status !== "success") {
    return (
      <p className="px-3 text-sm text-muted-foreground">
        {step.status === "running"
          ? "Running…"
          : step.status === "skipped"
            ? "Skipped because an earlier step failed."
            : "Waiting to run."}
      </p>
    )
  }

  return (
    <pre className="mx-3 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
      {JSON.stringify(step.output ?? {}, null, 2)}
    </pre>
  )
}

export function LogsPanel() {
  const { runState, runError, issues, selectedLogId, selectLog } = useRun()
  const nodeInfo = useStore(selectNodeInfo)
  const infoById = new Map(
    (JSON.parse(nodeInfo) as [string, keyof typeof nodeRegistry, string][]).map(
      ([id, type, title]) => [id, { type, title }]
    )
  )

  const order = runState?.order ?? []
  const selectedStep = selectedLogId
    ? runState?.steps[selectedLogId]
    : undefined

  const logs = (
    <div className="flex h-full min-h-0 flex-col">
      <PanelLabel>Logs</PanelLabel>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {issues.length > 0 ? (
          <ul className="flex flex-col gap-1 px-1.5">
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
        ) : order.length === 0 ? (
          <p className="px-1.5 text-sm text-muted-foreground">
            Press Run to execute the workflow. Each step will show up here.
          </p>
        ) : (
          <>
            {order.map((id) => {
              const info = infoById.get(id)
              return (
                <LogRow
                  key={id}
                  nodeId={id}
                  type={info?.type}
                  title={info?.title ?? "Deleted node"}
                  step={runState!.steps[id]}
                  selected={selectedLogId === id}
                  onSelect={selectLog}
                />
              )
            })}
            {runError && (
              <p className="flex items-start gap-2 px-2 pt-2 text-xs text-destructive">
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                Run failed: {runError}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )

  if (!selectedLogId || !runState) {
    return logs
  }

  return (
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel minSize="12rem">{logs}</ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize="12rem" defaultSize="50%">
        <div className="flex h-full min-h-0 flex-col">
          <PanelLabel>Output</PanelLabel>
          <div className="min-h-0 flex-1 overflow-y-auto pb-3">
            <OutputView step={selectedStep} />
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
