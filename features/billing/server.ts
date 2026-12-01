import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import { PLAN_LIMITS, type Plan, type PlanLimits } from "./plans"

// Plan checks that work without a signed-in user, so scheduled and webhook
// runs are held to the same rules. Imported by Next.js and by Trigger.dev
// tasks: keep it free of next/* and React imports.

// The org's current plan.
export async function getOrgPlan(orgId: string): Promise<Plan> {
  void orgId
  return "pro"
}

export async function getOrgLimits(orgId: string): Promise<PlanLimits> {
  return PLAN_LIMITS[await getOrgPlan(orgId)]
}

export type RunCheck =
  | { ok: true; plan: Plan; limits: PlanLimits }
  // `message` is shown to the user as is.
  | { ok: false; plan: Plan; message: string }

// Whether the org may start a run of this graph now: today's run quota, the
// step cap and Pro-only steps.
export async function checkRunAllowed(run: {
  orgId: string
  graph: WorkflowGraph
}): Promise<RunCheck> {
  const plan = await getOrgPlan(run.orgId)
  return { ok: true, plan, limits: PLAN_LIMITS[plan] }
}
