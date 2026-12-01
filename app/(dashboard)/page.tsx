"use client"

import { useTransition } from "react"
import { ArrowRight, PlusIcon, WorkflowIcon } from "lucide-react"
import Link from "next/link"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import {
  TemplateCard,
  useStartFromTemplate,
} from "@/features/templates/components/template-card"
import { featuredTemplates } from "@/features/templates/templates"
import { createWorkflowAction } from "@/features/workflows/action"
import { generateSlug } from "@/features/workflows/lib/generate-slug"

export default function Page() {
  const [isPending, startTransition] = useTransition()
  const template = useStartFromTemplate()

  const handleNewWorkflow = () => {
    startTransition(async () => {
      try {
        await createWorkflowAction(generateSlug())
      } catch {
        toast.error("Unable to create workflow")
      }
    })
  }

  return (
    // The page scrolls inside the app shell when the templates don't fit.
    <div className="h-full overflow-y-auto">
      <Empty className="relative isolate min-h-full overflow-hidden border-none p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 bg-[radial-gradient(ellipse_80%_70%_at_center,oklch(1_0_0)_0%,oklch(1_0_0_/_0.96)_42%,transparent_76%),linear-gradient(to_right,oklch(0.145_0_0_/_0.045)_1px,transparent_1px),linear-gradient(to_bottom,oklch(0.145_0_0_/_0.045)_1px,transparent_1px)] bg-[size:auto,72px_72px,72px_72px] dark:bg-[radial-gradient(ellipse_80%_70%_at_center,oklch(0.222_0_0)_0%,oklch(0.222_0_0_/_0.95)_42%,transparent_76%),linear-gradient(to_right,oklch(1_0_0_/_0.06)_1px,transparent_1px),linear-gradient(to_bottom,oklch(1_0_0_/_0.06)_1px,transparent_1px)]"
        />
        <EmptyHeader className="relative z-10 gap-3">
          <EmptyMedia
            className="mb-1 size-11 rounded-xl border border-border/70 bg-background/70 shadow-sm backdrop-blur-sm dark:bg-card/70 [&_svg:not([class*='size-'])]:size-5"
            variant="icon"
          >
            <WorkflowIcon />
          </EmptyMedia>
          <EmptyTitle className="text-base">No workflow selected</EmptyTitle>
          <EmptyDescription className="max-w-xs">
            Select a workflow from the sidebar, create a new one, or start from
            a template.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="relative z-10 pt-1">
          <Button
            className="h-10 px-4 shadow-sm"
            onClick={handleNewWorkflow}
            disabled={isPending || template.pendingId !== undefined}
          >
            {isPending ? <Spinner /> : <PlusIcon />}
            New workflow
          </Button>
        </EmptyContent>
        <section
          aria-label="Start from a template"
          className="relative z-10 flex w-full max-w-3xl flex-col gap-3 pt-4"
        >
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            Or start from a template
            <span className="h-px flex-1 bg-border" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {featuredTemplates.map((item) => (
              <TemplateCard
                key={item.id}
                template={item}
                pendingId={template.pendingId}
                onUse={template.start}
                compact
              />
            ))}
          </div>
          <Button asChild variant="link" size="sm" className="self-center">
            <Link href="/templates">
              Browse all templates
              <ArrowRight />
            </Link>
          </Button>
        </section>
      </Empty>
    </div>
  )
}
