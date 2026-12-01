// The rows of the Free vs Pro comparison, read from PLAN_LIMITS so the page
// can't say something the server doesn't enforce. Pure, so it is unit-tested.

import {
  PLAN_LIMITS,
  PRO_PRICE_USD,
  type Plan,
  type PlanLimits,
} from "./plans.ts"

// A limit as the page shows it: text, or a yes/no for a feature.
export type PlanValue = string | boolean

function minutes(seconds: number) {
  const value = Math.round(seconds / 60)
  return value === 1 ? "1 minute" : `${value} minutes`
}

// One entry per limit. `satisfies` makes a new limit in PlanLimits a type
// error here until it has a row.
const rows = {
  runsPerDay: {
    label: "Runs per day",
    show: (limits) => `${limits.runsPerDay}`,
  },
  maxStepsPerRun: {
    label: "Steps in one run",
    show: (limits) => `${limits.maxStepsPerRun}`,
  },
  maxRunSeconds: {
    label: "Longest run",
    show: (limits) => minutes(limits.maxRunSeconds),
  },
  maxActiveSchedules: {
    label: "Workflows on a schedule",
    show: (limits) => `${limits.maxActiveSchedules}`,
  },
  agent: { label: "Agent step", show: (limits) => limits.agent },
  replay: { label: "Session replay", show: (limits) => limits.replay },
} satisfies Record<
  keyof PlanLimits,
  { label: string; show: (limits: PlanLimits) => PlanValue }
>

export type ComparisonRow = { label: string } & Record<Plan, PlanValue>

export function planPrice(plan: Plan) {
  return plan === "pro" ? `$${PRO_PRICE_USD} a month` : "$0"
}

export function planComparison(): ComparisonRow[] {
  return [
    { label: "Price", free: planPrice("free"), pro: planPrice("pro") },
    ...Object.values(rows).map(({ label, show }) => ({
      label,
      free: show(PLAN_LIMITS.free),
      pro: show(PLAN_LIMITS.pro),
    })),
  ]
}

// A plan's limits in one line, e.g. under the current plan.
export function planSummary(plan: Plan) {
  const limits = PLAN_LIMITS[plan]
  return `${limits.runsPerDay} runs a day, up to ${limits.maxStepsPerRun} steps and ${minutes(limits.maxRunSeconds)} per run.`
}

// How many of today's runs are used, as the meter and the page say it.
export function usageText(runsToday: number, runsPerDay: number) {
  return runsToday >= runsPerDay
    ? `All ${runsPerDay} runs used today`
    : `${runsToday} of ${runsPerDay} runs today`
}

// The share of today's runs that is used, 0–100.
export function usagePercent(runsToday: number, runsPerDay: number) {
  if (runsPerDay <= 0) return 100
  return Math.min(100, Math.max(0, Math.round((runsToday / runsPerDay) * 100)))
}
