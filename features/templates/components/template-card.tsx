"use client"

import { useState, useTransition } from "react"
import { ChevronRight, CircleCheck, Pencil } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { createWorkflowFromTemplateAction } from "@/features/templates/actions"
import type { Template } from "@/features/templates/templates"
import { nodeRegistry } from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"

// Creates a workflow from a template and opens it. `pendingId` is the
// template being created, so its button can show a spinner and the others
// can be disabled.
export function useStartFromTemplate() {
  const router = useRouter()
  const [pendingId, setPendingId] = useState<string>()
  const [isPending, startTransition] = useTransition()

  const start = (templateId: string) => {
    setPendingId(templateId)
    startTransition(async () => {
      try {
        const result = await createWorkflowFromTemplateAction(templateId)
        if (!result.ok) {
          toast.error(result.message)
          return
        }
        router.push(`/workflows/${result.workflowId}`)
      } catch {
        toast.error("Unable to create the workflow. Try again.")
      }
    })
  }

  return { start, pendingId: isPending ? pendingId : undefined }
}

// The template's steps as a row of small icons, in the order they run.
function StepChips({ template }: { template: Template }) {
  const steps = template.graph.nodes.filter(
    (node) => node.data.kind !== "trigger"
  )

  return (
    <ol
      className="flex flex-wrap items-center gap-y-1"
      aria-label={`${steps.length} steps`}
    >
      {steps.map((node, index) => {
        const def = nodeRegistry[node.data.type]
        const Icon = def.icon
        return (
          <li key={node.id} className="flex items-center">
            {index > 0 && (
              <ChevronRight
                className="size-3 text-muted-foreground/60"
                aria-hidden
              />
            )}
            <span
              title={`${def.label}: ${node.data.title}`}
              className={cn(
                "flex size-6 items-center justify-center rounded-md",
                def.accent
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              <span className="sr-only">{def.label}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function TemplateCard({
  template,
  pendingId,
  onUse,
  compact = false,
}: {
  template: Template
  // The template a workflow is being created from right now, if any.
  pendingId: string | undefined
  onUse: (templateId: string) => void
  // The smaller card on the home page: no category or setup note.
  compact?: boolean
}) {
  const isCreating = pendingId === template.id

  return (
    <article className="flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-left text-card-foreground transition-colors hover:border-foreground/20">
      <div className="flex flex-col gap-1.5">
        {!compact && (
          <Badge variant="secondary" className="font-normal">
            {template.category}
          </Badge>
        )}
        <h3 className="text-sm font-semibold">{template.name}</h3>
        <p
          className={cn(
            "text-sm text-pretty text-muted-foreground",
            compact && "line-clamp-3"
          )}
        >
          {template.description}
        </p>
      </div>

      <StepChips template={template} />

      {!compact && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          {template.setup ? (
            <>
              <Pencil className="mt-0.5 size-3 shrink-0" aria-hidden />
              <span>
                <span className="font-medium text-foreground">
                  Before you run it:
                </span>{" "}
                {template.setup}
              </span>
            </>
          ) : (
            <>
              <CircleCheck
                className="mt-0.5 size-3 shrink-0 text-emerald-500"
                aria-hidden
              />
              Ready to run, nothing to set up.
            </>
          )}
        </p>
      )}

      <Button
        variant={compact ? "outline" : "default"}
        size="sm"
        className="mt-auto self-start"
        disabled={pendingId !== undefined}
        onClick={() => onUse(template.id)}
      >
        {isCreating && <Spinner />}
        Use template
      </Button>
    </article>
  )
}
