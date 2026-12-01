"use client"

import { Badge } from "@/components/ui/badge"
import type { Plan } from "@/features/billing/plans"
import { useProPlan } from "@/hooks/use-pro-plan"
import { cn } from "@/lib/utils"

// A small "Pro" label next to a step that needs the Pro plan, shown to
// organizations on Free. The step can still be added; running it is what
// the plan decides.
export function ProStepBadge({
  plan,
  className,
}: {
  // The plan the step needs (NodeDefinition.plan).
  plan: Plan | undefined
  className?: string
}) {
  const { isPro, isLoaded } = useProPlan()
  if (plan !== "pro" || !isLoaded || isPro) return null

  return (
    <Badge
      variant="secondary"
      title="Needs the Pro plan to run"
      className={cn("h-4 px-1.5 text-[0.625rem]", className)}
    >
      Pro
    </Badge>
  )
}
