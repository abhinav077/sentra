import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import {
  planComparison,
  planPrice,
  planSummary,
  usagePercent,
  usageText,
} from "../features/billing/comparison.ts"
import { PLAN_LIMITS, PRO_PRICE_USD } from "../features/billing/plans.ts"

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8")

test("the plan comparison has a row for the price and for every limit", () => {
  const rows = planComparison()
  assert.equal(rows.length, 1 + Object.keys(PLAN_LIMITS.free).length)
  assert.deepEqual(rows[0], {
    label: "Price",
    free: "$0",
    pro: `$${PRO_PRICE_USD} a month`,
  })

  const byLabel = Object.fromEntries(rows.map((row) => [row.label, row]))
  assert.equal(byLabel["Runs per day"].free, `${PLAN_LIMITS.free.runsPerDay}`)
  assert.equal(byLabel["Runs per day"].pro, `${PLAN_LIMITS.pro.runsPerDay}`)
  assert.equal(byLabel["Longest run"].free, "5 minutes")
  assert.equal(byLabel["Longest run"].pro, "30 minutes")
  assert.equal(byLabel["Agent step"].free, PLAN_LIMITS.free.agent)
  assert.equal(byLabel["Agent step"].pro, PLAN_LIMITS.pro.agent)
  assert.equal(byLabel["Session replay"].free, false)
  assert.equal(byLabel["Session replay"].pro, true)
})

test("a plan is summed up from its limits", () => {
  assert.equal(planPrice("free"), "$0")
  assert.equal(
    planSummary("free"),
    "10 runs a day, up to 25 steps and 5 minutes per run."
  )
  assert.match(planSummary("pro"), /^200 runs a day, up to 200 steps/)
})

test("usage reads as a count until the day's runs are used up", () => {
  assert.equal(usageText(0, 10), "0 of 10 runs today")
  assert.equal(usageText(7, 10), "7 of 10 runs today")
  assert.equal(usageText(10, 10), "All 10 runs used today")
  // More than the limit (the plan changed during the day).
  assert.equal(usageText(21, 10), "All 10 runs used today")

  assert.equal(usagePercent(0, 10), 0)
  assert.equal(usagePercent(7, 10), 70)
  assert.equal(usagePercent(21, 10), 100)
  assert.equal(usagePercent(1, 200), 1)
  assert.equal(usagePercent(5, 0), 100)
})

test("both replay routes refuse a plan without replay before touching the run", async () => {
  for (const path of [
    "app/api/runs/[runId]/replay/route.ts",
    "app/api/runs/[runId]/replay/[pageId]/route.ts",
  ]) {
    const route = await read(path)
    assert.match(
      route,
      /if \(!orgId\)[\s\S]*?getOrgLimits\(orgId\)\)\.replay[\s\S]*?REPLAY_LOCKED_MESSAGE[\s\S]*?status: 403[\s\S]*?getRun\(orgId, runId\)/,
      path
    )
  }
  // The live view stays on every plan.
  const live = await read("app/api/runs/[runId]/live/route.ts")
  assert.doesNotMatch(live, /getOrgLimits|getOrgPlan/)
})

test("the plan check can run in a Trigger.dev task", async () => {
  // No Next.js, React or @clerk/nextjs in what start-run.ts pulls in.
  for (const path of [
    "features/billing/server.ts",
    "features/billing/rules.ts",
    "features/billing/plans.ts",
    "features/workflows/lib/graph-limits.ts",
  ]) {
    const source = await read(path)
    assert.doesNotMatch(source, /from "(next|react|@clerk)[/"]/, path)
  }
})

test("useProPlan and the usage meter ask the server for the plan", async () => {
  const hook = await read("hooks/use-pro-plan.ts")
  assert.match(hook, /^"use client"/)
  assert.match(hook, /fetch\("\/api\/billing\/usage"/)
  assert.match(hook, /export function useProPlan\(\)/)
  // No client-only plan check that could disagree with the server.
  assert.doesNotMatch(hook, /has\(\s*\{\s*plan/)

  const route = await read("app/api/billing/usage/route.ts")
  assert.match(route, /await auth\(\)[\s\S]*?getOrgUsage\(orgId\)/)

  const meter = await read("features/billing/components/usage-meter.tsx")
  assert.match(meter, /<Suspense/)
  assert.match(meter, /getOrgUsage\(orgId\)/)
  const view = await read("features/billing/components/usage-meter-view.tsx")
  assert.match(view, /group-data-\[collapsible=icon\]:hidden/)
  assert.match(view, /hidden group-data-\[collapsible=icon\]:flex/)
})

test("a run refused by a limit offers an upgrade instead of a validation error", async () => {
  const runContext = await read("features/workflows/components/run-context.tsx")
  assert.match(
    runContext,
    /if \(result\.limit\) \{[\s\S]*?showRunLimit\(result\.issues\[0\]\?\.message, result\.upgrade\)[\s\S]*?\} else \{[\s\S]*?"Workflow can't run yet"/
  )
  const toast = await read("features/billing/components/limit-toast.tsx")
  assert.match(toast, /href="\/billing"/)

  const action = await read("features/workflows/action.ts")
  assert.match(
    action,
    /limit: true,\s+upgrade: \(await getOrgPlan\(orgId\)\) === "free"/
  )
})

test("the server refuses graphs that are too large to save or run", async () => {
  const action = await read("features/workflows/action.ts")
  assert.match(
    action,
    /export async function updateWorkflowGraphAction\([\s\S]*?graphSizeProblem\(graph\)[\s\S]*?await updateWorkflowGraph\(orgId, workflowId, graph\)/
  )
  assert.match(
    action,
    /export async function runWorkflowAction\([\s\S]*?graphSizeProblem\(graph\)[\s\S]*?validateWorkflow\(graph\)/
  )
})
