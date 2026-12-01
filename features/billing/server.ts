import { and, count, eq, gte } from "drizzle-orm"

import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import { db } from "@/lib/db"
import { workflowRuns } from "@/lib/db/schema"
import { PLAN_LIMITS, type Plan, type PlanLimits } from "./plans"
import {
  checkRun,
  devPlanOverride,
  planFromSubscription,
  startOfUtcDay,
  type RunCheck,
} from "./rules"

export type { RunCheck } from "./rules"

// Plan checks that work without a signed-in user, so scheduled and webhook
// runs are held to the same rules. Imported by Next.js and by Trigger.dev
// tasks: keep it free of next/*, React and @clerk/nextjs imports.

// Whether Clerk Billing is switched on for organizations. "unknown" when
// Clerk couldn't be asked.
export type BillingStatus = "on" | "off" | "unknown"

type BillingState = { plan: Plan; status: BillingStatus }

// The version of Clerk's Backend API whose billing responses
// planFromSubscription reads (the one @clerk/backend 3.13 uses).
const CLERK_API_VERSION = "2026-05-12"

// Asks Clerk for the org's subscription. Plain fetch rather than the SDK:
// this also runs inside Trigger.dev tasks, where @clerk/nextjs can't load.
async function fetchBillingState(orgId: string): Promise<BillingState> {
  const secretKey = process.env.CLERK_SECRET_KEY
  if (!secretKey) throw new Error("CLERK_SECRET_KEY is not configured")

  const response = await fetch(
    `https://api.clerk.com/v1/organizations/${encodeURIComponent(orgId)}/billing/subscription`,
    {
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Clerk-API-Version": CLERK_API_VERSION,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }
  )

  if (response.ok) {
    return {
      plan: planFromSubscription(await response.json(), Date.now()),
      status: "on",
    }
  }

  const body = (await response.json().catch(() => null)) as {
    errors?: { code?: string }[]
  } | null
  const code = body?.errors?.[0]?.code
  // Billing hasn't been enabled in the Clerk dashboard yet.
  if (code === "billing_not_enabled") return { plan: "free", status: "off" }
  // Billing is on, but this org has never had a subscription.
  if (response.status === 404) return { plan: "free", status: "on" }
  throw new Error(`Clerk answered ${response.status} ${code ?? ""}`.trim())
}

// Clerk's answer is kept for a minute per org, so pages and runs don't each
// wait on a request to Clerk.
const CACHE_MS = 60_000
// After a failed request, ask again sooner.
const RETRY_MS = 10_000
// How long the last good answer stands in while Clerk can't be reached.
const STALE_MS = 60 * 60_000

const cache = new Map<
  string,
  { state: BillingState; fetchedAt: number; expires: number }
>()
const pending = new Map<string, Promise<BillingState>>()

// Never rejects: when Clerk can't be asked, the org is on the free plan
// (or keeps its last known plan through a short outage).
function getBillingState(orgId: string, fresh = false): Promise<BillingState> {
  const cached = cache.get(orgId)
  if (!fresh && cached && cached.expires > Date.now()) {
    return Promise.resolve(cached.state)
  }

  let request = pending.get(orgId)
  if (!request) {
    request = fetchBillingState(orgId)
      .then((state) => {
        const now = Date.now()
        if (cache.size > 5000) cache.clear()
        cache.set(orgId, { state, fetchedAt: now, expires: now + CACHE_MS })
        return state
      })
      .catch((error) => {
        console.error("Could not read the org's plan from Clerk", error)
        const now = Date.now()
        const last = cache.get(orgId)
        if (last && now - last.fetchedAt < STALE_MS) {
          cache.set(orgId, { ...last, expires: now + RETRY_MS })
          return last.state
        }
        const state: BillingState = { plan: "free", status: "unknown" }
        cache.set(orgId, { state, fetchedAt: 0, expires: now + RETRY_MS })
        return state
      })
      .finally(() => pending.delete(orgId))
    pending.set(orgId, request)
  }
  return request
}

// DEV_PLAN=pro|free picks the plan while developing. NODE_ENV is passed
// explicitly so a production build drops it at compile time.
function devPlan() {
  return devPlanOverride({
    NODE_ENV: process.env.NODE_ENV,
    DEV_PLAN: process.env.DEV_PLAN,
  })
}

// The org's current plan.
export async function getOrgPlan(orgId: string): Promise<Plan> {
  return devPlan() ?? (await getBillingState(orgId)).plan
}

export async function getOrgLimits(orgId: string): Promise<PlanLimits> {
  return PLAN_LIMITS[await getOrgPlan(orgId)]
}

// Runs the org has started since midnight UTC, from any trigger.
export async function countRunsToday(orgId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.orgId, orgId),
        gte(workflowRuns.startedAt, startOfUtcDay(new Date()))
      )
    )
  return row?.value ?? 0
}

export type OrgUsage = { plan: Plan; limits: PlanLimits; runsToday: number }

// What the usage meter and the billing page show.
export async function getOrgUsage(orgId: string): Promise<OrgUsage> {
  const [plan, runsToday] = await Promise.all([
    getOrgPlan(orgId),
    countRunsToday(orgId),
  ])
  return { plan, limits: PLAN_LIMITS[plan], runsToday }
}

// For the billing page: asks Clerk again rather than using the cached
// answer, so a plan bought a moment ago shows up (and the cache is renewed
// for everything else). `devPlan` is set while DEV_PLAN overrides the plan.
export async function getOrgBilling(
  orgId: string
): Promise<{ status: BillingStatus; devPlan?: Plan }> {
  const { status } = await getBillingState(orgId, true)
  return { status, devPlan: devPlan() }
}

// Whether the org may start a run of this graph now: the graph's size,
// today's run quota, Pro-only steps and the step cap.
export async function checkRunAllowed(run: {
  orgId: string
  graph: WorkflowGraph
}): Promise<RunCheck> {
  const [plan, runsToday] = await Promise.all([
    getOrgPlan(run.orgId),
    countRunsToday(run.orgId),
  ])
  return checkRun({ plan, runsToday, graph: run.graph })
}
