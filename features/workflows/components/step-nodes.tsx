import { memo } from "react"
import {
  type Edge,
  Handle,
  NodeToolbar,
  Position,
  type NodeProps,
  useReactFlow,
} from "@xyflow/react"
import { useRoom } from "@liveblocks/react/suspense"
import { Check, Copy, LoaderCircle, Plus, Trash2, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { StepState } from "@/features/workflows/lib/execution"
import { parseExtractFields } from "@/features/workflows/lib/extract-fields"
import { parseRunInputs } from "@/features/workflows/lib/run-inputs"
import {
  nodeRegistry,
  type NodeDefinition,
  type NodeField,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"
import { SavedLoginName } from "./login-input"
import { useQuickAdd } from "./quick-add"
import { useRun } from "./run-context"
import { findFreePosition, nextTitle } from "./use-add-node"

// The handle element is a large, invisible hit area; the visible bar is drawn
// by its ::after pseudo-element on the outer side (where React Flow attaches
// the edge) and grows on hover.
const handleShape =
  "w-5! min-w-0! rounded-none! border-0! bg-transparent! after:absolute after:top-1/2 after:h-3.5 after:w-1.5 after:-translate-y-1/2 after:bg-border after:transition-all hover:after:h-5 hover:after:w-2 hover:after:bg-primary"
const handleBase = `h-9! ${handleShape}`
const targetHandleClass = `${handleBase} after:left-0 after:rounded-l-xs`
const sourceHandleClass = `${handleBase} after:right-0 after:rounded-r-xs`
// One per output of a step that branches. They sit in rows a little shorter
// than a single handle, so their hit areas don't overlap.
const branchHandleClass = `h-7! ${handleShape} after:right-0 after:rounded-r-xs`
const addNextClass =
  "nodrag nopan absolute top-1/2 -right-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-full border bg-background text-muted-foreground opacity-0 shadow-sm transition-opacity group-hover/node:opacity-100 hover:border-primary hover:text-primary focus-visible:opacity-100"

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
        (status === "skipped" || status === "stopped") && "opacity-50"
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

// A field's value as the node shows it on one line.
function fieldSummary(field: NodeField, value: string | undefined) {
  if (field.input === "inputs") {
    return parseRunInputs(value)
      .map((item) => item.name)
      .join(", ")
  }
  // A webhook URL or an API key isn't shown on the canvas.
  if (field.secret) return value ? "••••••••" : ""
  if (field.input === "select") {
    // Nothing chosen yet means the first option, as in the Editor.
    const option =
      field.options?.find((item) => item.value === value) ?? field.options?.[0]
    return option?.label ?? value ?? ""
  }
  if (field.input !== "fields") return value ?? ""
  return parseExtractFields(value)
    .map((item) => item.name)
    .join(", ")
}

// The output a finished Condition or Loop step went on from.
function takenBranch(type: string, step: StepState | undefined) {
  if (step?.status !== "success") return undefined
  if (type === "condition") return step.output?.result ? "true" : "false"
  return type === "loop" ? "done" : undefined
}

function NodeActions({ id }: { id: string }) {
  const { getNode, getNodes, addNodes, deleteElements, updateNode } =
    useReactFlow<StepNodeType, Edge>()
  const room = useRoom()

  const duplicate = () => {
    const node = getNode(id)
    if (!node || node.data.kind === "trigger") return
    const def = nodeRegistry[node.data.type]
    const nodes = getNodes()
    const copyId = crypto.randomUUID()
    room.batch(() => {
      updateNode(id, { selected: false })
      addNodes({
        id: copyId,
        type: "step",
        selected: true,
        position: findFreePosition(
          { x: node.position.x + 40, y: node.position.y + 40 },
          nodes
        ),
        data: {
          ...node.data,
          title: nextTitle(def.label, node.data.type, nodes),
          values: { ...node.data.values },
        },
      })
    })
  }

  const isTrigger = getNode(id)?.data.kind === "trigger"

  return (
    <div className="flex items-center gap-0.5 rounded-md border bg-popover p-0.5 shadow-sm">
      {!isTrigger && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              aria-label="Duplicate step"
              onClick={duplicate}
            >
              <Copy className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Duplicate</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            className="size-7 text-destructive hover:text-destructive"
            aria-label="Delete step"
            onClick={() => void deleteElements({ nodes: [{ id }] })}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Delete (⌫)</TooltipContent>
      </Tooltip>
    </div>
  )
}

function StepNodeComponent({ id, data, selected }: NodeProps<StepNodeType>) {
  const { type, kind, title, values } = data
  const def: NodeDefinition | undefined = nodeRegistry[type]
  const { getStep, hasIssue } = useRun()
  const openQuickAdd = useQuickAdd()
  const step = getStep(id)
  const status = step?.status

  if (!def) return null

  // A trigger starts the flow and takes no input, so it has no target handle.
  const hasTarget = kind !== "trigger"
  const isFailed = status === "failed" || hasIssue(id)
  const taken = takenBranch(type, step)

  // Opens the menu to add a step after this one. A step that branches says
  // which of its outputs the new step hangs off.
  const handleAddNext = (
    event: React.MouseEvent<HTMLButtonElement>,
    sourceHandle?: string
  ) => {
    event.stopPropagation()
    const root = event.currentTarget.closest("[data-quick-add-root]")
    const button = event.currentTarget.getBoundingClientRect()
    const origin = root?.getBoundingClientRect() ?? { left: 0, top: 0 }
    openQuickAdd({
      anchor: { x: button.right - origin.left + 4, y: button.top - origin.top },
      connectFrom: id,
      sourceHandle,
    })
  }

  return (
    <div
      className={cn(
        "group/node relative w-65 rounded-(--radius) border-2 border-border bg-card text-card-foreground transition-colors",
        status === "running" && "border-blue-500",
        isFailed && "border-destructive",
        selected && "ring-2 ring-ring ring-offset-2 ring-offset-background"
      )}
    >
      <NodeToolbar position={Position.Top} align="end" offset={8}>
        <NodeActions id={id} />
      </NodeToolbar>

      {hasTarget && (
        <Handle
          type="target"
          position={Position.Left}
          className={targetHandleClass}
        />
      )}

      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <StepIcon def={def} status={status} />
        <span className="truncate text-sm font-semibold">{title}</span>
        {status === "running" && step?.progress && (
          <span
            className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums"
            title="The item the loop is on"
          >
            {step.progress.pass} / {step.progress.total}
          </span>
        )}
      </div>

      {def.fields.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border px-3 py-2">
          {def.fields.map((field: NodeField) => {
            const summary = fieldSummary(field, values[field.key])
            return (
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
                    !summary && "text-muted-foreground/60 italic"
                  )}
                >
                  {field.input === "login" ? (
                    <SavedLoginName id={values[field.key]} />
                  ) : (
                    summary || "Not set"
                  )}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {def.branches ? (
        // A Condition or a Loop: one labelled output per row, each with its
        // own handle and quick-add button.
        <div className="flex flex-col border-t border-border py-1">
          {def.branches.map((branch) => (
            <div
              key={branch.id}
              className={cn(
                "relative flex h-7 items-center justify-end pr-4 pl-3 text-xs font-medium text-muted-foreground",
                taken === branch.id && "text-foreground"
              )}
            >
              {branch.label}
              <Handle
                type="source"
                id={branch.id}
                position={Position.Right}
                className={branchHandleClass}
              />
              <button
                type="button"
                aria-label={`Add a step to "${branch.label}"`}
                title={`Add a step to "${branch.label}"`}
                onClick={(event) => handleAddNext(event, branch.id)}
                className={addNextClass}
              >
                <Plus className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <>
          <Handle
            type="source"
            position={Position.Right}
            className={sourceHandleClass}
          />

          {/* Quick add: appears on hover, next to the output handle. */}
          <button
            type="button"
            aria-label="Add a connected step"
            title="Add a connected step"
            onClick={handleAddNext}
            className={addNextClass}
          >
            <Plus className="size-3.5" />
          </button>
        </>
      )}
    </div>
  )
}

export const StepNode = memo(StepNodeComponent)
