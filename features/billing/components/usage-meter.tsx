import { Suspense } from "react"
import { auth } from "@clerk/nextjs/server"

import { getOrgUsage } from "@/features/billing/server"
import { UsageMeterView } from "./usage-meter-view"

// Shown at the bottom of the app sidebar: the org's plan and how many of
// today's runs it has used. It streams in after the page, so the one count
// query (and the plan, cached for a minute) never holds a page back.
export function UsageMeter() {
  return (
    <Suspense
      fallback={
        <div
          aria-hidden
          className="h-[4.125rem] rounded-md border border-sidebar-border/60 group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:border-0"
        />
      }
    >
      <LoadedUsageMeter />
    </Suspense>
  )
}

async function LoadedUsageMeter() {
  const { orgId } = await auth()
  if (!orgId) return null

  // The sidebar must still render when the database or Clerk is unreachable.
  const usage = await getOrgUsage(orgId).catch(() => undefined)
  if (!usage) return null

  return <UsageMeterView orgId={orgId} initial={usage} />
}
