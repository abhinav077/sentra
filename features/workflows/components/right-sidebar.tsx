"use client"

import { useMemo, useRef, useState, useTransition } from "react"
import {
  type Edge,
  type ReactFlowState,
  useReactFlow,
  useStore,
} from "@xyflow/react"
import {
  Bell,
  Eraser,
  History,
  MoreHorizontal,
  Play,
  Share2,
  Square,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import { useRoom } from "@liveblocks/react/suspense"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ResizablePanel } from "@/components/ui/resizable"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { ProStepBadge } from "@/features/billing/components/pro-badge"
import {
  clearStepCacheAction,
  deleteWorkflowAction,
} from "@/features/workflows/action"
import {
  createReference,
  getAncestors,
  getReferences,
  renameReferences,
} from "@/features/workflows/lib/execution"
import { getNodeOutputs } from "@/features/workflows/nodes/node-outputs"
import { cn } from "@/lib/utils"
import { FieldControl } from "./field-control"
import { NotificationsDialog } from "./notifications-dialog"
import { useRun } from "./run-context"
import { ShareDialog } from "./share-dialog"
import { TriggerSettings } from "./trigger-settings"
import { useAddNode } from "./use-add-node"
import { VersionsDialog } from "./versions-dialog"

import {
  nodeRegistry,
  type NodeDefinition,
  type NodeField,
  type NodeType,
  type StepNodeKind,
  type StepNodeType,
} from "@/features/workflows/nodes/nodes-registery"

// This file builds up to the RightSidebar component exported at the bottom: a
// header with workflow actions (delete, run), then two tabs — a Toolbar for
// adding nodes and an Editor for tweaking the selected node. Each helper below is
// defined just above the block that uses it.

// ---------------------------------------------------------------------------
// Shared pieces — used by both the Toolbar and the Editor.
// ---------------------------------------------------------------------------

// The accent-colored icon chip, mirroring the node on the canvas.
function NodeIcon({ type, className }: { type: NodeType; className?: string }) {
  const def = nodeRegistry[type]
  const Icon = def.icon
  return (
    <span
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md",
        def.accent,
        className
      )}
    >
      <Icon className="size-3.5" />
    </span>
  )
}

// A titled, scrollable panel. Each tab renders its content inside one.
function Section({
  title,
  icon,
  children,
}: {
  title: string
  icon?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-y border-border bg-card px-3 py-1.5 text-sm font-semibold">
        {icon}
        {title}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Editor tab — edits the fields of the selected node.
// ---------------------------------------------------------------------------

type FieldElement = HTMLInputElement | HTMLTextAreaElement

// A single editor field for a node property.
function FieldInput({
  field,
  value,
  onChange,
  onFocus,
}: {
  field: NodeField
  value: string
  onChange: (value: string) => void
  onFocus: (element: FieldElement) => void
}) {
  const props = {
    id: field.key,
    value,
    placeholder: field.placeholder,
    onChange: (e: React.ChangeEvent<FieldElement>) => onChange(e.target.value),
    onFocus: (e: React.FocusEvent<FieldElement>) => onFocus(e.target),
    onSelect: (e: React.SyntheticEvent<FieldElement>) =>
      onFocus(e.currentTarget),
  }

  return field.multiline ? (
    <Textarea {...props} className="min-h-24 text-sm" />
  ) : (
    <Input {...props} />
  )
}

type Connection = {
  nodeId: string
  type: NodeType
  title: string
  key: string
  label: string
}

// The outputs of every node upstream of nodeId, which its fields can reference.
// Serialized so the sidebar only re-renders when the list actually changes,
// not on every node drag.
function useConnections(nodeId: string | undefined): Connection[] {
  const serialized = useStore((state: ReactFlowState) => {
    if (!nodeId) return "[]"
    const nodes = state.nodes as StepNodeType[]
    const graph = { nodes, edges: state.edges }
    const ancestorIds = new Set(getAncestors(graph, nodeId))
    const connections: Connection[] = nodes
      .filter((node) => ancestorIds.has(node.id))
      .flatMap((node) =>
        getNodeOutputs(node).map((output) => ({
          nodeId: node.id,
          type: node.data.type,
          title: node.data.title,
          key: output.key,
          label: output.label,
        }))
      )
    return JSON.stringify(connections)
  })
  return useMemo(() => JSON.parse(serialized) as Connection[], [serialized])
}

// The Editor tab: one input per field on the selected node, or an empty state.
// Renames a node and rewrites every {{Old.key}} reference to it.
function TitleInput({ node }: { node: StepNodeType }) {
  const { getNodes, updateNodeData } = useReactFlow<StepNodeType, Edge>()
  const room = useRoom()
  const [draft, setDraft] = useState(node.data.title)
  const [prevTitle, setPrevTitle] = useState(node.data.title)
  if (node.data.title !== prevTitle) {
    setPrevTitle(node.data.title)
    setDraft(node.data.title)
  }

  const commit = () => {
    const next = draft.trim().replace(/[{}.]/g, "")
    const previous = node.data.title
    if (!next || next === previous) {
      setDraft(previous)
      return
    }
    const nodes = getNodes()
    if (nodes.some((n) => n.id !== node.id && n.data.title === next)) {
      toast.error(`A step called "${next}" already exists`)
      setDraft(previous)
      return
    }
    room.batch(() => {
      updateNodeData(node.id, { title: next })
      for (const other of nodes) {
        const values = Object.fromEntries(
          Object.entries(other.data.values).map(([key, value]) => [
            key,
            renameReferences(value, previous, next),
          ])
        )
        if (JSON.stringify(values) !== JSON.stringify(other.data.values)) {
          updateNodeData(other.id, { values })
        }
      }
    })
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="node-title" className="text-xs">
        Name
      </Label>
      <Input
        id="node-title"
        value={draft}
        maxLength={60}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur()
          if (e.key === "Escape") {
            setDraft(node.data.title)
            e.currentTarget.blur()
          }
        }}
      />
    </div>
  )
}

function Inspector({
  node,
  workflowId,
}: {
  node: StepNodeType | undefined
  workflowId: string
}) {
  const { updateNodeData } = useReactFlow<StepNodeType, Edge>()
  const connections = useConnections(node?.id)
  // The field (and caret position) a clicked connection is inserted into.
  const lastFocus = useRef<{ key: string; start: number; end: number }>(null)

  if (!node) {
    return (
      <Section title="Editor">
        <p className="p-3 text-sm text-muted-foreground">No node selected</p>
      </Section>
    )
  }

  const { type, title, values } = node.data
  const def: NodeDefinition = nodeRegistry[type]

  const setValue = (key: string, value: string) =>
    // Merge into the latest values so concurrent edits to other fields (e.g.
    // from a collaborator) aren't overwritten.
    updateNodeData(node.id, (current) => ({
      values: { ...current.data.values, [key]: value },
    }))

  const insertReference = (connection: Connection) => {
    const reference = createReference(connection.title, connection.key)
    // References go into text fields only.
    const textFields = def.fields.filter((field) => !field.input)
    const target =
      textFields.find((field) => field.key === lastFocus.current?.key) ??
      textFields.find((field) => field.multiline) ??
      textFields[0]
    if (!target) return

    const current = values[target.key] ?? ""
    const focus =
      lastFocus.current?.key === target.key ? lastFocus.current : undefined
    const start = focus ? Math.min(focus.start, current.length) : current.length
    const end = focus ? Math.min(focus.end, current.length) : current.length
    setValue(
      target.key,
      current.slice(0, start) + reference + current.slice(end)
    )
    lastFocus.current = {
      key: target.key,
      start: start + reference.length,
      end: start + reference.length,
    }
  }

  // What is wrong with a field's {{references}}: a step that doesn't run
  // before this one, or a value the Start step doesn't have.
  const upstreamTitles = new Set(connections.map((c) => c.title))
  const referenceWarnings = (value: string) => {
    const warnings = getReferences(value).flatMap(({ title, key }) => {
      if (!upstreamTitles.has(title)) {
        return `“${title}” isn’t connected before this step, so it won’t be filled in.`
      }
      const outputs = connections.filter((c) => c.title === title)
      return nodeRegistry[outputs[0].type].kind === "trigger" &&
        !outputs.some((c) => c.key === key)
        ? `“${title}” has no input called “${key}”, so it won’t be filled in.`
        : []
    })
    return [...new Set(warnings)]
  }

  return (
    <Section title={title} icon={<NodeIcon type={type} />}>
      <div className="flex flex-col gap-3 p-3">
        <TitleInput key={node.id} node={node} />
        {def.fields.length === 0
          ? def.kind !== "trigger" && (
              <p className="text-xs text-muted-foreground">No properties</p>
            )
          : def.fields.map((field: NodeField) => (
              <div key={field.key} className="flex flex-col gap-1.5">
                <Label htmlFor={field.key} className="text-xs">
                  {field.label}
                  {field.required && (
                    <span className="text-destructive" aria-hidden>
                      *
                    </span>
                  )}
                </Label>
                {field.input ? (
                  <FieldControl
                    field={field}
                    value={values[field.key] ?? ""}
                    onChange={(value) => setValue(field.key, value)}
                  />
                ) : (
                  <FieldInput
                    field={field}
                    value={values[field.key] ?? ""}
                    onChange={(value) => setValue(field.key, value)}
                    onFocus={(element) => {
                      lastFocus.current = {
                        key: field.key,
                        start: element.selectionStart ?? element.value.length,
                        end: element.selectionEnd ?? element.value.length,
                      }
                    }}
                  />
                )}
                {field.hint && (
                  <p className="text-xs text-muted-foreground">{field.hint}</p>
                )}
                {referenceWarnings(values[field.key] ?? "").map((warning) => (
                  <p
                    key={warning}
                    className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400"
                  >
                    <TriangleAlert className="mt-0.5 size-3 shrink-0" />
                    {warning}
                  </p>
                ))}
              </div>
            ))}

        {def.kind === "trigger" && <TriggerSettings workflowId={workflowId} />}

        {def.fields.length > 0 && connections.length > 0 && (
          <div className="mt-1 flex flex-col gap-2 border-t border-dashed border-border pt-3">
            <div>
              <p className="text-xs font-medium">Connections</p>
              <p className="text-xs text-muted-foreground">
                Click to insert an upstream value into a field.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {connections.map((connection) => (
                <Button
                  key={`${connection.nodeId}:${connection.key}`}
                  variant="outline"
                  size="sm"
                  className="h-7 max-w-full gap-1.5 px-1.5 text-xs font-normal"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertReference(connection)}
                >
                  <NodeIcon type={connection.type} className="size-4" />
                  <span className="truncate">
                    {connection.title} · {connection.label}
                  </span>
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Toolbar tab — adds nodes to the canvas, grouped by kind.
// ---------------------------------------------------------------------------

// The Toolbar's groups, one accordion section per node kind.
const sections: { kind: StepNodeKind; label: string }[] = [
  { kind: "trigger", label: "Triggers" },
  { kind: "action", label: "Actions" },
]

// Every node type from the registry, filtered into the groups below.
const definitions = Object.values(nodeRegistry) as NodeDefinition[]

// The Toolbar tab: a button per node type that adds it to the canvas.
function Palette({ selected }: { selected: StepNodeType | undefined }) {
  const add = useAddNode()

  return (
    <Section title="Toolbar">
      {selected && (
        <p className="px-3 pt-2 text-xs text-muted-foreground">
          New actions are added after{" "}
          <span className="font-medium text-foreground">
            {selected.data.title}
          </span>
          .
        </p>
      )}
      <Accordion
        type="multiple"
        defaultValue={sections.map((s) => s.kind)}
        className="px-3 py-2"
      >
        {sections.map((section) => (
          <AccordionItem
            key={section.kind}
            value={section.kind}
            className="not-last:border-b-0"
          >
            <AccordionTrigger className="py-2 text-xs font-medium text-muted-foreground hover:no-underline">
              {section.label}
            </AccordionTrigger>
            <AccordionContent className="flex flex-col gap-0.5">
              {definitions
                .filter((def) => def.kind === section.kind)
                .map((def) => (
                  <Button
                    key={def.type}
                    variant="ghost"
                    onClick={() =>
                      add(def.type as NodeType, {
                        // With a step selected, new actions go after it.
                        connectFrom:
                          def.kind === "action" ? selected?.id : undefined,
                      })
                    }
                    title={def.description}
                    className="justify-start gap-2.5 px-1.5 text-xs"
                  >
                    <NodeIcon type={def.type as NodeType} />
                    {def.label}
                    <ProStepBadge plan={def.plan} className="ml-auto" />
                  </Button>
                ))}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Header — workflow-level actions shown above the tabs.
// ---------------------------------------------------------------------------

// The "..." menu for workflow-level actions.
function ActionsMenu({ workflowId }: { workflowId: string }) {
  const [confirmOpen, setConfirmOpen] = useState(false)
  // The workflow-level dialog that is open, if any.
  const [dialog, setDialog] = useState<"notifications" | "versions" | "share">()
  const closeDialog = (open: boolean) => {
    if (!open) setDialog(undefined)
  }
  const [isDeleting, startTransition] = useTransition()
  const router = useRouter()

  const handleDelete = () => {
    startTransition(async () => {
      try {
        await deleteWorkflowAction(workflowId)
        router.replace("/")
      } catch {
        toast.error("Unable to delete workflow")
      }
    })
  }

  const handleClearCache = async () => {
    try {
      const removed = await clearStepCacheAction(workflowId)
      toast.success(
        removed > 0
          ? "Step cache cleared. The next run will use the AI again."
          : "The step cache is already empty."
      )
    } catch {
      toast.error("Unable to clear the step cache")
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" variant="ghost" aria-label="Workflow actions">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <DropdownMenuItem
            className="text-xs [&_svg:not([class*='size-'])]:size-3.5"
            onSelect={() => setDialog("versions")}
          >
            <History />
            Version history
          </DropdownMenuItem>
          <DropdownMenuItem
            className="text-xs [&_svg:not([class*='size-'])]:size-3.5"
            onSelect={() => setDialog("share")}
          >
            <Share2 />
            Share
          </DropdownMenuItem>
          <DropdownMenuItem
            className="text-xs [&_svg:not([class*='size-'])]:size-3.5"
            onSelect={() => setDialog("notifications")}
          >
            <Bell />
            Notifications
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-xs [&_svg:not([class*='size-'])]:size-3.5"
            onSelect={handleClearCache}
          >
            <Eraser />
            Clear step cache
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            className="text-xs [&_svg:not([class*='size-'])]:size-3.5"
            onSelect={() => setConfirmOpen(true)}
          >
            <Trash2 />
            Delete workflow
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <VersionsDialog
        workflowId={workflowId}
        open={dialog === "versions"}
        onOpenChange={closeDialog}
      />
      <ShareDialog
        workflowId={workflowId}
        open={dialog === "share"}
        onOpenChange={closeDialog}
      />
      <NotificationsDialog
        workflowId={workflowId}
        open={dialog === "notifications"}
        onOpenChange={closeDialog}
      />
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this workflow?</AlertDialogTitle>
            <AlertDialogDescription>
              The workflow and its canvas will be removed for everyone in your
              organization. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDeleting}
              onClick={(e) => {
                e.preventDefault()
                handleDelete()
              }}
            >
              {isDeleting && <Spinner />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// Kicks off a run of the current workflow, or stops the one in progress.
function RunButton() {
  const { isStarting, isRunning, start, stop } = useRun()

  if (isRunning) {
    return (
      <Button size="sm" variant="destructive" onClick={stop}>
        <Square fill="currentColor" />
        Stop
      </Button>
    )
  }

  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={isStarting}
      onClick={() => start()}
    >
      {isStarting ? <Spinner /> : <Play fill="currentColor" />}
      Run
    </Button>
  )
}

// ---------------------------------------------------------------------------
// The sidebar itself — header on top, then the Toolbar / Editor tabs.
// ---------------------------------------------------------------------------

// The node the Editor edits: only when exactly one node is selected. Returns the
// node object from the store as-is, so the sidebar re-renders only when that
// node (or the selection) changes, not on every change elsewhere in the graph.
function selectSelectedNode(state: ReactFlowState) {
  const selected = state.nodes.filter((node) => node.selected)
  return selected.length === 1 ? (selected[0] as StepNodeType) : undefined
}

export function RightSidebar({ workflowId }: { workflowId: string }) {
  const [tab, setTab] = useState("toolbar")

  const selected = useStore(selectSelectedNode)

  // Jump to the Editor whenever a different node gets selected. Adjusting state
  // during render (instead of in an effect) avoids an extra paint on the old tab.
  const [prevSelectedId, setPrevSelectedId] = useState(selected?.id)
  if (selected?.id !== prevSelectedId) {
    setPrevSelectedId(selected?.id)
    if (selected) setTab("editor")
  }

  return (
    <ResizablePanel
      className="bg-background"
      defaultSize="16rem"
      minSize="14rem"
      maxSize="36rem"
      groupResizeBehavior="preserve-pixel-size"
    >
      <Tabs value={tab} onValueChange={setTab} className="size-full gap-0">
        <div className="flex items-center justify-between border-b border-border p-2">
          <ActionsMenu workflowId={workflowId} />
          <RunButton />
        </div>
        <TabsList className="m-2 w-fit bg-background">
          <TabsTrigger
            value="toolbar"
            className="flex-none rounded-sm data-active:bg-accent! data-active:text-accent-foreground! data-active:shadow-none! dark:data-active:border-transparent!"
          >
            Toolbar
          </TabsTrigger>
          <TabsTrigger
            value="editor"
            className="flex-none rounded-sm data-active:bg-accent! data-active:text-accent-foreground! data-active:shadow-none! dark:data-active:border-transparent!"
          >
            Editor
          </TabsTrigger>
        </TabsList>
        <TabsContent value="toolbar" className="flex min-h-0 flex-col">
          <Palette selected={selected} />
        </TabsContent>
        <TabsContent value="editor" className="flex min-h-0 flex-col">
          <Inspector node={selected} workflowId={workflowId} />
        </TabsContent>
      </Tabs>
    </ResizablePanel>
  )
}
