import { memo } from "react"
import { Handle, Position, type NodeProps } from "@xyflow/react"
import { Check, LoaderCircle, X } from "lucide-react"

import {
  nodeRegistry,
  type NodeDefinition,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"
import { useRun } from "./run-context"

function StepIcon({
  def,
  status,
}: {
  def: NodeDefinition
  status: string | undefined
}) {
  const Icon = status === "running" ? LoaderCircle : def.icon

  return (
    <div
      className={cn(
        "relative flex size-7 shrink-0 items-center justify-center rounded-md",
        def.accent,
        status === "skipped" && "opacity-50"
      )}
    >
      <Icon className={cn("size-4", status === "running" && "animate-spin")} />
      {status === "success" && (
        <span className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-card">
          <Check className="size-2.5" strokeWidth={3} />
        </span>
      )}
      {status === "failed" && (
        <span className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-destructive text-white ring-2 ring-card">
          <X className="size-2.5" strokeWidth={3} />
        </span>
      )}
    </div>
  )
}

function StepNodeComponent({ id, data, selected }: NodeProps<StepNodeType>) {
  const { type, kind, title, values } = data
  const def: NodeDefinition | undefined = nodeRegistry[type]
  const { getStep, hasIssue } = useRun()
  const status = getStep(id)?.status

  if (!def) return null

  // A trigger starts the flow and takes no input, so it has no target handle.
  const hasTarget = kind !== "trigger"
  const isFailed = status === "failed" || hasIssue(id)

  return (
    <div
      className={cn(
        "max-w-80 min-w-50 rounded-(--radius) border-2 border-border bg-card text-card-foreground transition-colors",
        status === "running" && "border-blue-500",
        isFailed && "border-destructive",
        selected && "ring-2 ring-ring ring-offset-2 ring-offset-background"
      )}
    >
      {hasTarget && (
        <Handle
          type="target"
          position={Position.Left}
          style={{ transform: "translate(-100%, -50%)" }}
          className="h-3.5! w-1.5! min-w-0! rounded-l-xs! rounded-r-none! border-0! bg-border!"
        />
      )}

      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <StepIcon def={def} status={status} />
        <span className="truncate text-sm font-semibold">{title}</span>
      </div>

      {def.fields.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border px-3 py-2">
          {def.fields.map((field) => (
            <div
              key={field.key}
              className="flex min-w-0 items-baseline gap-3 text-xs"
            >
              <span className="shrink-0 text-muted-foreground">
                {field.label}
              </span>
              <span
                className={cn(
                  "ml-auto truncate font-medium",
                  !values[field.key] && "text-muted-foreground/60 italic"
                )}
              >
                {values[field.key] || "Not set"}
              </span>
            </div>
          ))}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        style={{ transform: "translate(100%, -50%)" }}
        className="h-3.5! w-1.5! min-w-0! rounded-l-none! rounded-r-xs! border-0! bg-border!"
      />
    </div>
  )
}

export const StepNode = memo(StepNodeComponent)
