"use client"

import { useState } from "react"
import { formatDistanceToNowStrict } from "date-fns"
import {
  Box,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleStop,
  CircleX,
  type LucideIcon,
} from "lucide-react"

import {
  highlightStepId,
  type PublicGraph,
  type PublicRun,
  type PublicStep,
} from "@/features/share/lib"
import { OutputValue } from "@/features/workflows/components/output-value"
import {
  formatDuration,
  type StepStatus,
} from "@/features/workflows/lib/execution"
import {
  nodeRegistry,
  type NodeDefinition,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"
import { ShareReplay } from "./share-replay"

const registry: Record<string, NodeDefinition | undefined> = nodeRegistry

const RUN_STATUS: Record<
  PublicRun["status"],
  { label: string; icon: LucideIcon; className: string }
> = {
  completed: {
    label: "Completed",
    icon: CircleCheck,
    className:
      "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-400",
  },
  failed: {
    label: "Failed",
    icon: CircleX,
    className: "bg-destructive/10 text-destructive ring-destructive/20",
  },
  stopped: {
    label: "Stopped",
    icon: CircleStop,
    className: "bg-muted text-muted-foreground ring-border",
  },
  // A share only ever shows a finished run; this is here for completeness.
  running: {
    label: "Running",
    icon: CircleDashed,
    className: "bg-muted text-muted-foreground ring-border",
  },
}

const STEP_STATUS: Record<
  StepStatus,
  { label: string; icon: LucideIcon; className: string }
> = {
  success: { label: "Done", icon: CircleCheck, className: "text-emerald-500" },
  failed: { label: "Failed", icon: CircleX, className: "text-destructive" },
  skipped: {
    label: "Skipped",
    icon: CircleSlash,
    className: "text-muted-foreground",
  },
  stopped: {
    label: "Stopped",
    icon: CircleStop,
    className: "text-muted-foreground",
  },
  pending: {
    label: "Not run",
    icon: CircleDashed,
    className: "text-muted-foreground",
  },
  running: {
    label: "Not finished",
    icon: CircleDashed,
    className: "text-muted-foreground",
  },
}

const CACHE_LABEL = {
  hit: "Replayed from the step cache, without the AI",
  healed: "The saved action had stopped working and the AI repaired it",
} as const

function StepBody({
  step,
  screenshot,
}: {
  step: PublicStep
  screenshot: string | undefined
}) {
  return (
    <div className="flex flex-col gap-3 px-3 pt-1 pb-4 sm:px-4 sm:pl-14">
      {step.status === "failed" ? (
        <pre className="rounded-md bg-destructive/10 p-3 font-mono text-xs whitespace-pre-wrap text-destructive">
          {step.error ?? "This step failed."}
        </pre>
      ) : step.status === "success" ? (
        <div className="min-w-0 text-sm">
          <OutputValue value={step.output ?? {}} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {step.status === "skipped"
            ? "Skipped because an earlier step failed."
            : step.status === "stopped"
              ? "The run was stopped before this step finished."
              : "This step didn't run."}
        </p>
      )}
      {(step.retries > 0 || (step.cache && step.cache !== "miss")) && (
        <p className="text-xs text-muted-foreground">
          {[
            step.cache && step.cache !== "miss"
              ? CACHE_LABEL[step.cache]
              : undefined,
            step.retries > 0
              ? `Tried again ${step.retries} time${step.retries === 1 ? "" : "s"} before this result`
              : undefined,
          ]
            .filter(Boolean)
            .join(". ")}
          .
        </p>
      )}
      {screenshot && (
        <a
          href={screenshot}
          target="_blank"
          rel="noreferrer"
          title="Open the full-size screenshot"
          className="block max-w-2xl"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- served by the share's own route */}
          <img
            src={screenshot}
            alt="The page after this step"
            loading="lazy"
            className="w-full rounded-md border"
          />
        </a>
      )}
    </div>
  )
}

// The shared run: how it went overall, its recording when there is one, and
// every step with its status, duration, output and screenshot.
export function ShareRun({
  token,
  graph,
  run,
}: {
  token: string
  graph: PublicGraph
  run: PublicRun
}) {
  const [open, setOpen] = useState(() => {
    const first = highlightStepId(run)
    return new Set(first ? [first] : [])
  })
  const nodes = new Map(graph.nodes.map((node) => [node.id, node.data]))
  const status = RUN_STATUS[run.status]
  const StatusIcon = status.icon
  const started = new Date(run.startedAt)
  // Added to image URLs so a newer run never shows an older run's picture.
  const version = started.getTime()

  const toggle = (id: string, isOpen: boolean) =>
    setOpen((current) => {
      if (current.has(id) === isOpen) return current
      const next = new Set(current)
      if (isOpen) next.add(id)
      else next.delete(id)
      return next
    })

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="text-lg font-semibold tracking-tight">Run</h2>
        <span
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium ring-1 ring-inset",
            status.className
          )}
        >
          <StatusIcon className="size-3.5" aria-hidden />
          {status.label}
        </span>
        <p className="text-sm text-muted-foreground">
          <time
            dateTime={run.startedAt}
            title={started.toLocaleString()}
            suppressHydrationWarning
          >
            {formatDistanceToNowStrict(started, { addSuffix: true })}
          </time>
          {run.durationMs > 0 && <> · took {formatDuration(run.durationMs)}</>}
        </p>
      </div>

      {run.error && (
        <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          The run failed: {run.error}
        </p>
      )}

      {run.hasReplay && <ShareReplay token={token} />}

      {run.order.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          This run has no steps to show.
        </p>
      ) : (
        <ol className="divide-y overflow-hidden rounded-xl border bg-card">
          {run.order.map((id, index) => {
            const step = run.steps[id]
            const node = nodes.get(id)
            const def = node ? registry[node.type] : undefined
            const Icon = def?.icon ?? Box
            const stepStatus = STEP_STATUS[step.status]
            const StepIcon = stepStatus.icon
            const dimmed = ["pending", "skipped", "stopped"].includes(
              step.status
            )

            return (
              <li key={id}>
                <details
                  className="group"
                  open={open.has(id)}
                  onToggle={(event) => toggle(id, event.currentTarget.open)}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-3 transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted/50 sm:gap-3 sm:px-4 [&::-webkit-details-marker]:hidden">
                    <span
                      className={cn(
                        "flex size-7 shrink-0 items-center justify-center rounded-md",
                        def?.accent ?? "bg-muted text-muted-foreground",
                        dimmed && "opacity-40"
                      )}
                    >
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block truncate text-sm font-medium",
                          dimmed && "text-muted-foreground"
                        )}
                      >
                        {node?.title ?? "A step that has since been removed"}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        Step {index + 1}
                        {def ? ` · ${def.label}` : ""}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "flex shrink-0 items-center gap-1 text-xs",
                        stepStatus.className
                      )}
                    >
                      <StepIcon className="size-3.5" aria-hidden />
                      <span className="max-sm:sr-only">{stepStatus.label}</span>
                    </span>
                    <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                      {step.durationMs !== undefined
                        ? formatDuration(step.durationMs)
                        : ""}
                    </span>
                    <ChevronRight
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                      aria-hidden
                    />
                  </summary>
                  <StepBody
                    step={step}
                    screenshot={
                      step.hasScreenshot
                        ? `/api/share/${token}/screenshots/${encodeURIComponent(id)}?v=${version}`
                        : undefined
                    }
                  />
                </details>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
