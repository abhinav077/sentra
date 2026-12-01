// The plan rules as plain functions: facts in, a decision out. No database,
// Clerk or Next.js here, so they are unit-tested directly; server.ts gathers
// the facts.

import { getExecutionOrder } from "../workflows/lib/execution.ts"
import { graphSizeProblem } from "../workflows/lib/graph-limits.ts"
import type { WorkflowGraph } from "../workflows/nodes/workflow-graph"
import {
  PLAN_LABELS,
  PLAN_LIMITS,
  PRO_NODE_TYPES,
  PRO_PLAN_KEY,
  type Plan,
  type PlanLimits,
} from "./plans.ts"

export type RunCheck =
  | { ok: true; plan: Plan; limits: PlanLimits }
  // `message` is shown to the user as is.
  | { ok: false; plan: Plan; message: string }

// A step type as its name in the editor: "agent" → "Agent".
export function stepTypeLabel(type: string) {
  return type
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
}

// The plan forced by DEV_PLAN, for trying Pro features before billing is set
// up. It never applies in production.
export function devPlanOverride(env: {
  NODE_ENV?: string
  DEV_PLAN?: string
}): Plan | undefined {
  if (env.NODE_ENV === "production") return undefined
  const value = env.DEV_PLAN?.trim().toLowerCase()
  return value === "pro" || value === "free" ? value : undefined
}

// Subscription item statuses that still give the org its plan: "active",
// "past_due" (a payment failed and Clerk is retrying the card) and
// "canceled" until the period that was paid for ends.
const PAID_STATUSES = new Set(["active", "past_due"])

// The plan in a Clerk billing subscription (the JSON of
// GET /v1/organizations/<id>/billing/subscription). Anything unexpected is
// the free plan.
export function planFromSubscription(subscription: unknown, now: number): Plan {
  const items = (subscription as { subscription_items?: unknown } | null)
    ?.subscription_items
  if (!Array.isArray(items)) return "free"

  const paidForPro = items.some((item) => {
    const { status, plan, period_end } = (item ?? {}) as {
      status?: unknown
      plan?: { slug?: unknown } | null
      period_end?: unknown
    }
    const slug = plan?.slug
    if (slug !== PRO_PLAN_KEY && slug !== `org:${PRO_PLAN_KEY}`) return false
    if (typeof status !== "string") return false
    if (PAID_STATUSES.has(status)) return true
    return (
      status === "canceled" &&
      typeof period_end === "number" &&
      period_end > now
    )
  })
  return paidForPro ? "pro" : "free"
}

// The start of the UTC day `now` is in. Daily quotas count from here.
export function startOfUtcDay(now: Date) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  )
}

export type RunStep = { type: string; title: string }

// The steps a run of this graph would execute (the trigger included, as the
// run counts it too). A graph with a loop is counted whole; validation
// reports the loop itself.
export function reachableSteps(graph: WorkflowGraph): RunStep[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  let order: string[]
  try {
    order = getExecutionOrder(graph)
  } catch {
    order = graph.nodes.map((node) => node.id)
  }
  return order.flatMap((id) => {
    const node = byId.get(id)
    return node ? [{ type: node.data.type, title: node.data.title }] : []
  })
}

// Whether an org on `plan` that has started `runsToday` runs today may run
// these steps now.
export function decideRun(facts: {
  plan: Plan
  runsToday: number
  steps: RunStep[]
}): RunCheck {
  const { plan, runsToday, steps } = facts
  const limits = PLAN_LIMITS[plan]
  const name = PLAN_LABELS[plan]
  const refuse = (message: string): RunCheck => ({ ok: false, plan, message })
  const pro = PLAN_LIMITS.pro

  if (runsToday >= limits.runsPerDay) {
    return refuse(
      plan === "free"
        ? `You've used all ${limits.runsPerDay} of today's runs on the ${name} plan. Upgrade to Pro for ${pro.runsPerDay} a day, or try again tomorrow.`
        : `You've used all ${limits.runsPerDay} of today's runs on the ${name} plan. The count starts again at midnight UTC.`
    )
  }

  if (plan !== "pro") {
    const locked = steps.find((step) => PRO_NODE_TYPES.includes(step.type))
    if (locked) {
      return refuse(
        `The ${stepTypeLabel(locked.type)} step needs the Pro plan. Upgrade to run this workflow, or remove "${locked.title}".`
      )
    }
  }

  if (steps.length > limits.maxStepsPerRun) {
    return refuse(
      plan === "free"
        ? `This workflow would run ${steps.length} steps, and the ${name} plan allows ${limits.maxStepsPerRun} per run. Upgrade to Pro for up to ${pro.maxStepsPerRun}, or remove some steps.`
        : `This workflow would run ${steps.length} steps, and the ${name} plan allows ${limits.maxStepsPerRun} per run. Remove some steps and try again.`
    )
  }

  return { ok: true, plan, limits }
}

// The whole check for one graph: its size first, then the plan's rules.
export function checkRun(facts: {
  plan: Plan
  runsToday: number
  graph: WorkflowGraph
}): RunCheck {
  const { plan, runsToday, graph } = facts
  const tooLarge = graphSizeProblem(graph)
  if (tooLarge) return { ok: false, plan, message: tooLarge }
  return decideRun({ plan, runsToday, steps: reachableSteps(graph) })
}
