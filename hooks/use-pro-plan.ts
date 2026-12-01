"use client"

import { useEffect, useSyncExternalStore } from "react"
import { useAuth } from "@clerk/nextjs"

import type { OrgUsage, Plan } from "@/features/billing/plans"

// The active org's plan and usage as the server sees them (Clerk Billing, or
// DEV_PLAN while developing), shared by every component on the page. The
// sidebar's usage meter fills it in from the server render; after that it is
// re-read from /api/billing/usage.

type Snapshot = { orgId: string; usage: OrgUsage }

let snapshot: Snapshot | undefined
let loading: Promise<void> | undefined
let loadedAt = 0
// The org a first load was already started for, so a failed request isn't
// repeated on every render.
let requestedFor: string | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publish(next: Snapshot) {
  loadedAt = Date.now()
  const same =
    snapshot?.orgId === next.orgId &&
    snapshot.usage.plan === next.usage.plan &&
    snapshot.usage.runsToday === next.usage.runsToday
  if (same) return
  snapshot = next
  for (const listener of listeners) listener()
}

// Hands the store what a server component already loaded.
export function setUsage(orgId: string, usage: OrgUsage) {
  publish({ orgId, usage })
}

// Reads the plan and usage again, e.g. after a run started or was refused.
export function refreshUsage(): Promise<void> {
  loading ??= fetch("/api/billing/usage", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return
      publish((await response.json()) as Snapshot)
    })
    .catch(() => undefined)
    .finally(() => {
      loading = undefined
    })
  return loading
}

// The same, unless it was read within the last `maxAgeMs`.
export function refreshUsageIfOlder(maxAgeMs: number) {
  if (Date.now() - loadedAt >= maxAgeMs) void refreshUsage()
}

// The active org's plan, limits and runs used today. Undefined until known.
export function useOrgUsage(): OrgUsage | undefined {
  const { orgId } = useAuth()
  const current = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => undefined
  )
  const known = !!orgId && current?.orgId === orgId

  useEffect(() => {
    if (!orgId || known || requestedFor === orgId) return
    requestedFor = orgId
    void refreshUsage()
  }, [orgId, known])

  return known ? current.usage : undefined
}

// Whether the active org is on the Pro plan. `isLoaded` is false until the
// server has answered, so nothing flashes as locked in the meantime.
export function useProPlan(): {
  isPro: boolean
  isLoaded: boolean
  plan?: Plan
} {
  const usage = useOrgUsage()
  return { isPro: usage?.plan === "pro", isLoaded: !!usage, plan: usage?.plan }
}
