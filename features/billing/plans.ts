// Plans and what each one allows. Pure data: imported by the editor, the
// server and the Trigger.dev tasks. Change a limit here and it applies
// everywhere.

export type Plan = "free" | "pro"

export type PlanLimits = {
  // Runs an org may start per day (UTC), from any trigger.
  runsPerDay: number
  // Steps one run may execute (each pass of a loop counts).
  maxStepsPerRun: number
  // The longest one run may take.
  maxRunSeconds: number
  // Workflows that may have a schedule switched on at the same time.
  maxActiveSchedules: number
  // Whether the Agent step can be used.
  agent: boolean
  // Whether session replay can be watched.
  replay: boolean
}

export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: {
    runsPerDay: 10,
    maxStepsPerRun: 25,
    maxRunSeconds: 5 * 60,
    maxActiveSchedules: 1,
    agent: false,
    replay: false,
  },
  pro: {
    runsPerDay: 200,
    maxStepsPerRun: 200,
    maxRunSeconds: 30 * 60,
    maxActiveSchedules: 20,
    agent: true,
    replay: true,
  },
}

export const PLAN_LABELS: Record<Plan, string> = { free: "Free", pro: "Pro" }

// The Pro plan's monthly price, as shown on the pricing page. The price that
// is charged is the one set on the plan in the Clerk dashboard.
export const PRO_PRICE_USD = 20

// The key of the Pro plan in Clerk Billing (Dashboard → Billing → Plans).
export const PRO_PLAN_KEY = "pro"

// Step types only the Pro plan can run.
export const PRO_NODE_TYPES: readonly string[] = ["agent"]

// What the usage meter and the billing page show for an org.
export type OrgUsage = { plan: Plan; limits: PlanLimits; runsToday: number }

// Shown wherever a free org meets session replay (the API and the editor).
export const REPLAY_LOCKED_MESSAGE =
  "Session replay is part of the Pro plan. Upgrade to watch recordings of your runs."
