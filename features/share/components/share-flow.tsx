"use client"

import { memo, useMemo } from "react"
import {
  Background,
  Controls,
  type Edge,
  Handle,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
} from "@xyflow/react"
import { Box, Check, Lock, X } from "lucide-react"

import { useTheme } from "@/components/theme-provider"
import {
  handleIds,
  type PublicGraph,
  type PublicNode,
} from "@/features/share/lib"
import type { StepStatus } from "@/features/workflows/lib/execution"
import {
  nodeRegistry,
  type NodeDefinition,
  type NodeField,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"

type ShareNodeData = PublicNode["data"] & {
  // How the step ended in the shared run, if it ran.
  status?: StepStatus
  // The named handles its edges attach to (see handleIds).
  sources: string[]
  targets: string[]
}

type ShareNodeType = Node<ShareNodeData, "step">

const registry: Record<string, NodeDefinition | undefined> = nodeRegistry

// Small, fixed bars: there is nothing to connect on a read-only canvas.
const handleClass =
  "h-3.5! w-1.5! min-w-0! rounded-xs! border-0! bg-border! pointer-events-none!"

// A field's value on one line. Lists saved as JSON (an Extract's fields, a
// Start step's inputs) are shown as their names.
function fieldSummary(field: NodeField, value: string | undefined) {
  if (!value) return ""
  if (field.options) {
    return (
      field.options.find((option) => option.value === value)?.label ?? value
    )
  }
  if (!field.input) return value
  try {
    const parsed: unknown = JSON.parse(value)
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) =>
          typeof item === "object" && item !== null && "name" in item
            ? String(item.name)
            : ""
        )
        .filter(Boolean)
        .join(", ")
    }
  } catch {
    // Not a list; show it as it is.
  }
  return value
}

// Where the n-th of `count` named handles sits along the step's side.
function handleTop(index: number, count: number) {
  return `${((index + 1) / (count + 1)) * 100}%`
}

// A step as visitors see it: the same card as in the editor, without any of
// the editing or run controls.
function ShareNodeComponent({ data }: NodeProps<ShareNodeType>) {
  const { type, kind, title, values, hidden, status, sources, targets } = data
  const def = registry[type]
  const Icon = def?.icon ?? Box

  return (
    <div
      className={cn(
        "relative w-65 rounded-(--radius) border-2 border-border bg-card text-card-foreground",
        status === "failed" && "border-destructive"
      )}
    >
      {kind !== "trigger" && (
        <Handle
          type="target"
          position={Position.Left}
          isConnectable={false}
          className={handleClass}
        />
      )}
      {targets.map((id, index) => (
        <Handle
          key={id}
          id={id}
          type="target"
          position={Position.Left}
          isConnectable={false}
          className={handleClass}
          style={{ top: handleTop(index, targets.length) }}
        />
      ))}

      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <div
          className={cn(
            "relative flex size-7 shrink-0 items-center justify-center rounded-md",
            def?.accent ?? "bg-muted text-muted-foreground",
            (status === "skipped" || status === "stopped") && "opacity-50"
          )}
        >
          <Icon className="size-4" />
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
        <span className="truncate text-sm font-semibold">{title}</span>
      </div>

      {def && def.fields.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border px-3 py-2">
          {def.fields.map((field) => {
            const isHidden = hidden.includes(field.key)
            const summary = fieldSummary(field, values[field.key])
            return (
              <div
                key={field.key}
                className="flex min-w-0 items-baseline gap-3 text-xs"
              >
                <span className="shrink-0 text-muted-foreground">
                  {field.label}
                </span>
                {isHidden ? (
                  <span className="ml-auto flex items-center gap-1 text-muted-foreground">
                    <Lock className="size-3 self-center" aria-hidden />
                    Hidden
                  </span>
                ) : (
                  <span
                    className={cn(
                      "ml-auto truncate font-medium",
                      !summary && "text-muted-foreground/60 italic"
                    )}
                  >
                    {summary || "Not set"}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* The default handle comes first: edges without a handle id attach
          to a step's first source handle. */}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className={cn(handleClass, sources.length > 0 && "opacity-0")}
      />
      {sources.map((id, index) => (
        <Handle
          key={id}
          id={id}
          type="source"
          position={Position.Right}
          isConnectable={false}
          className={handleClass}
          style={{ top: handleTop(index, sources.length) }}
        >
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-[130%] text-[0.625rem] leading-none whitespace-nowrap text-muted-foreground">
            {id}
          </span>
        </Handle>
      ))}
    </div>
  )
}

const nodeTypes = { step: memo(ShareNodeComponent) }

// The workflow as a read-only canvas: it can be panned and zoomed, nothing
// else. Built from the redacted graph only (no Liveblocks room, no editing).
export function ShareFlow({
  graph,
  statuses,
}: {
  graph: PublicGraph
  statuses: Record<string, StepStatus>
}) {
  const { resolvedTheme } = useTheme()

  const nodes = useMemo(
    () =>
      graph.nodes.map((node): ShareNodeType => ({
        ...node,
        data: {
          ...node.data,
          status: statuses[node.id],
          sources: handleIds(graph.edges, node.id, "source"),
          targets: handleIds(graph.edges, node.id, "target"),
        },
      })),
    [graph, statuses]
  )
  const edges = useMemo(
    () =>
      graph.edges.map((edge): Edge => ({
        ...edge,
        type: "smoothstep",
        style: { strokeWidth: 1.75 },
      })),
    [graph]
  )

  return (
    <ReactFlow
      defaultNodes={nodes}
      defaultEdges={edges}
      nodeTypes={nodeTypes}
      colorMode={resolvedTheme}
      nodesDraggable={false}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      zoomOnDoubleClick={false}
      // The page scrolls normally over the canvas; zoom with a pinch or the
      // buttons.
      zoomOnScroll={false}
      preventScrolling={false}
      fitView
      fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
      minZoom={0.1}
      maxZoom={1.5}
    >
      <Background gap={24} />
      <Controls showInteractive={false} />
    </ReactFlow>
  )
}
