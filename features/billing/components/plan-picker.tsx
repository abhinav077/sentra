"use client"

import { Component, useEffect } from "react"
import { PricingTable } from "@clerk/nextjs"

import { Skeleton } from "@/components/ui/skeleton"
import type { OrgUsage } from "@/features/billing/plans"
import { setUsage } from "@/hooks/use-pro-plan"
import { BillingOffNote } from "./billing-notes"

// Clerk's pricing table throws while it mounts if Billing is off for the
// instance (in development). The page only renders it when the server saw
// Billing switched on; this catches the case where they disagree.
class BillingBoundary extends Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? <BillingOffNote /> : this.props.children
  }
}

// Clerk's plans for the active organization: subscribe, switch or cancel.
// Checkout happens in Clerk's own drawer.
export function PlanPicker() {
  return (
    <BillingBoundary>
      <PricingTable
        for="organization"
        newSubscriptionRedirectUrl="/billing"
        fallback={<Skeleton className="h-64 w-full rounded-xl" />}
      />
    </BillingBoundary>
  )
}

// Passes the plan and usage this page was rendered with to the sidebar meter
// and useProPlan, so a plan bought a moment ago shows everywhere at once.
export function UsageSync({
  orgId,
  usage,
}: {
  orgId: string
  usage: OrgUsage
}) {
  useEffect(() => {
    setUsage(orgId, usage)
  }, [orgId, usage])
  return null
}
