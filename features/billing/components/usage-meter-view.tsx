"use client"

import { useEffect } from "react"
import { useAuth } from "@clerk/nextjs"
import Link from "next/link"
import { usePathname } from "next/navigation"

import { Progress } from "@/components/ui/progress"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { usagePercent, usageText } from "@/features/billing/comparison"
import {
  PLAN_LABELS,
  PLAN_LIMITS,
  type OrgUsage,
} from "@/features/billing/plans"
import {
  refreshUsageIfOlder,
  setUsage,
  useOrgUsage,
} from "@/hooks/use-pro-plan"
import { cn } from "@/lib/utils"

// How often the count is read again while the tab is in view. Runs started
// by a schedule, a webhook or a teammate change it without this page knowing.
const REFRESH_MS = 30_000

// A small ring that fills up with today's usage, for the collapsed sidebar.
function UsageRing({ percent, full }: { percent: number; full: boolean }) {
  const radius = 6
  const length = 2 * Math.PI * radius
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="-rotate-90">
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2.5"
        className="stroke-sidebar-border"
      />
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={`${(percent / 100) * length} ${length}`}
        className={full ? "stroke-destructive" : "stroke-primary"}
      />
    </svg>
  )
}

export function UsageMeterView({
  orgId,
  initial,
}: {
  // What the server rendered the sidebar with.
  orgId: string
  initial: OrgUsage
}) {
  const { orgId: activeOrgId } = useAuth()
  const pathname = usePathname()
  const live = useOrgUsage()

  // Share the server's numbers with useProPlan, now and whenever the sidebar
  // is rendered again.
  const { plan: initialPlan, runsToday: initialRuns } = initial
  useEffect(() => {
    setUsage(orgId, {
      plan: initialPlan,
      limits: PLAN_LIMITS[initialPlan],
      runsToday: initialRuns,
    })
  }, [orgId, initialPlan, initialRuns])

  // The sidebar isn't rendered again when the page changes, so read the
  // count again then, when the tab comes back into view, and now and then.
  useEffect(() => {
    refreshUsageIfOlder(5000)
  }, [pathname])
  useEffect(() => {
    const whenVisible = () => {
      if (document.visibilityState === "visible") refreshUsageIfOlder(5000)
    }
    const timer = window.setInterval(whenVisible, REFRESH_MS)
    window.addEventListener("focus", whenVisible)
    document.addEventListener("visibilitychange", whenVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("focus", whenVisible)
      document.removeEventListener("visibilitychange", whenVisible)
    }
  }, [])

  // Until the browser has newer numbers, show what the server rendered
  // (unless the user has switched to another organization since).
  const switched = !!activeOrgId && activeOrgId !== orgId
  const usage = live ?? (switched ? undefined : initial)
  if (!usage) return null

  const { plan, limits, runsToday } = usage
  const percent = usagePercent(runsToday, limits.runsPerDay)
  const full = runsToday >= limits.runsPerDay
  const text = usageText(runsToday, limits.runsPerDay)
  const planName = `${PLAN_LABELS[plan]} plan`

  return (
    <>
      <div className="flex flex-col gap-1.5 rounded-md border border-sidebar-border px-2.5 py-2 text-xs group-data-[collapsible=icon]:hidden">
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/billing"
            className="truncate font-medium underline-offset-4 hover:underline"
          >
            {planName}
          </Link>
          {plan === "free" && (
            <Link
              href="/billing"
              className="shrink-0 font-medium text-primary underline-offset-4 hover:underline"
            >
              Upgrade
            </Link>
          )}
        </div>
        <Progress
          value={percent}
          aria-hidden
          className={cn(
            full && "[&>[data-slot=progress-indicator]]:bg-destructive"
          )}
        />
        <p
          className={cn(
            "truncate tabular-nums",
            full ? "text-destructive" : "text-sidebar-foreground/70"
          )}
        >
          {text}
        </p>
      </div>
      {/* The collapsed sidebar is an icon rail: a ring with the same numbers
          in its tooltip. */}
      <SidebarMenu className="hidden group-data-[collapsible=icon]:flex">
        <SidebarMenuItem>
          <SidebarMenuButton asChild tooltip={`${planName} · ${text}`}>
            <Link href="/billing" aria-label={`${planName}: ${text}`}>
              <UsageRing percent={percent} full={full} />
              <span>{text}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </>
  )
}
