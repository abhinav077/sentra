"use client"

import { useState, useTransition } from "react"
import { type Edge, useReactFlow } from "@xyflow/react"
import { Sparkles } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { suggestStepFixAction, type StepFix } from "@/features/workflows/action"
import { toGraph } from "@/features/workflows/lib/execution"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import { useRun } from "./run-context"

// Under a failed step's error: asks the AI what went wrong and shows the
// field changes it proposes, to apply in one click.
export function FixWithAi({
  runId,
  nodeId,
}: {
  runId: string
  nodeId: string
}) {
  const { getNodes, getEdges, updateNodeData } = useReactFlow<
    StepNodeType,
    Edge
  >()
  const { workflowId, start, isRunning, isStarting } = useRun()
  const [fix, setFix] = useState<StepFix>()
  const [applied, setApplied] = useState(false)
  const [isThinking, startTransition] = useTransition()

  const suggest = () =>
    startTransition(async () => {
      try {
        const result = await suggestStepFixAction(
          workflowId,
          runId,
          nodeId,
          toGraph(getNodes(), getEdges())
        )
        if (result.ok) setFix(result.fix)
        else toast.error(result.message)
      } catch {
        toast.error("The AI request failed. Try again.")
      }
    })

  const apply = (runAfter: boolean) => {
    if (!fix) return
    const changed = Object.fromEntries(
      fix.changes.map((change) => [change.key, change.value])
    )
    // One update, so one undo step.
    updateNodeData(nodeId, (node) => ({
      values: { ...node.data.values, ...changed },
    }))
    setApplied(true)

    if (!runAfter) {
      toast.success("Fix applied. Run the workflow to try it.")
      return
    }
    // The canvas updates on its next render, so run the patched graph.
    const graph = toGraph(getNodes(), getEdges())
    start({
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.id === nodeId
          ? {
              ...node,
              data: {
                ...node.data,
                values: { ...node.data.values, ...changed },
              },
            }
          : node
      ),
    })
  }

  if (!fix) {
    return (
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={isThinking}
          onClick={suggest}
        >
          {isThinking ? <Spinner /> : <Sparkles className="text-violet-500" />}
          {isThinking ? "Looking at what went wrong…" : "Fix with AI"}
        </Button>
        {isThinking && (
          <span className="text-xs text-muted-foreground">
            This can take up to a minute.
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-md border p-3 text-sm">
      <p className="flex items-center gap-1.5 text-xs font-medium">
        <Sparkles className="size-3.5 text-violet-500" aria-hidden />
        {fix.fixable ? "Suggested fix" : "Not something a step edit can fix"}
      </p>
      <p>{fix.explanation}</p>

      {fix.changes.map((change) => (
        <dl key={change.key} className="flex flex-col gap-1 text-xs">
          <dt className="font-medium text-muted-foreground">{change.label}</dt>
          {change.before && (
            <dd className="rounded bg-destructive/10 px-2 py-1 break-words whitespace-pre-wrap text-muted-foreground line-through">
              {change.before}
            </dd>
          )}
          <dd className="rounded bg-emerald-500/10 px-2 py-1 break-words whitespace-pre-wrap">
            {change.after}
          </dd>
        </dl>
      ))}

      {fix.fixable &&
        (applied ? (
          <p className="text-xs text-muted-foreground">
            Applied to the step. Undo (⌘Z) brings the old values back.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={isRunning || isStarting}
              onClick={() => apply(true)}
            >
              Apply and run
            </Button>
            <Button size="sm" variant="outline" onClick={() => apply(false)}>
              Apply
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setFix(undefined)}>
              Dismiss
            </Button>
          </div>
        ))}
    </div>
  )
}
