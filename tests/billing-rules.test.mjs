import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import { PLAN_LIMITS, PRO_NODE_TYPES } from "../features/billing/plans.ts"
import {
  checkRun,
  decideRun,
  devPlanOverride,
  planFromSubscription,
  reachableSteps,
  startOfUtcDay,
  stepTypeLabel,
} from "../features/billing/rules.ts"
import {
  graphSizeProblem,
  MAX_GRAPH_BYTES,
  MAX_GRAPH_EDGES,
  MAX_GRAPH_NODES,
} from "../features/workflows/lib/graph-limits.ts"

const node = (id, type = "act", values = {}) => ({
  id,
  type: "step",
  position: { x: 0, y: 0 },
  data: {
    type,
    kind: type === "start" ? "trigger" : "action",
    title: id,
    values,
  },
})
const edge = (source, target) => ({ id: `${source}-${target}`, source, target })

// Start → a1 → a2 → … as one chain.
function chain(types) {
  const nodes = [
    node("Start", "start"),
    ...types.map((type, i) => node(`${type} ${i + 1}`, type)),
  ]
  return {
    nodes,
    edges: nodes.slice(1).map((n, i) => edge(nodes[i].id, n.id)),
  }
}
const steps = (count, type = "act") =>
  Array.from({ length: count }, (_, i) => ({ type, title: `${type} ${i + 1}` }))

test("a run within the plan is allowed and gets the plan's limits", () => {
  for (const plan of ["free", "pro"]) {
    const result = decideRun({ plan, runsToday: 0, steps: steps(3) })
    assert.deepEqual(result, { ok: true, plan, limits: PLAN_LIMITS[plan] })
  }
})

test("the daily quota refuses the run after the last allowed one", () => {
  const free = PLAN_LIMITS.free.runsPerDay
  assert.equal(
    decideRun({ plan: "free", runsToday: free - 1, steps: steps(2) }).ok,
    true
  )
  const refused = decideRun({ plan: "free", runsToday: free, steps: steps(2) })
  assert.deepEqual(refused, {
    ok: false,
    plan: "free",
    message:
      "You've used all 10 of today's runs on the Free plan. Upgrade to Pro for 200 a day, or try again tomorrow.",
  })

  // Pro has its own, larger quota and nothing to upgrade to.
  assert.equal(
    decideRun({ plan: "pro", runsToday: free, steps: steps(2) }).ok,
    true
  )
  const pro = decideRun({
    plan: "pro",
    runsToday: PLAN_LIMITS.pro.runsPerDay,
    steps: steps(2),
  })
  assert.equal(pro.ok, false)
  assert.match(pro.message, /all 200 of today's runs on the Pro plan/)
  assert.doesNotMatch(pro.message, /Upgrade/)
})

test("a Pro-only step is refused on Free and allowed on Pro", () => {
  const withAgent = [...steps(2), { type: "agent", title: "Find flights" }]
  assert.deepEqual(
    decideRun({ plan: "free", runsToday: 0, steps: withAgent }),
    {
      ok: false,
      plan: "free",
      message:
        'The Agent step needs the Pro plan. Upgrade to run this workflow, or remove "Find flights".',
    }
  )
  assert.equal(
    decideRun({ plan: "pro", runsToday: 0, steps: withAgent }).ok,
    true
  )
})

test("more steps than the plan's cap are refused", () => {
  const cap = PLAN_LIMITS.free.maxStepsPerRun
  assert.equal(
    decideRun({ plan: "free", runsToday: 0, steps: steps(cap) }).ok,
    true
  )
  const refused = decideRun({
    plan: "free",
    runsToday: 0,
    steps: steps(cap + 1),
  })
  assert.equal(refused.ok, false)
  assert.equal(
    refused.message,
    "This workflow would run 26 steps, and the Free plan allows 25 per run. Upgrade to Pro for up to 200, or remove some steps."
  )
  assert.equal(
    decideRun({ plan: "pro", runsToday: 0, steps: steps(cap + 1) }).ok,
    true
  )
  const pro = decideRun({
    plan: "pro",
    runsToday: 0,
    steps: steps(PLAN_LIMITS.pro.maxStepsPerRun + 1),
  })
  assert.equal(pro.ok, false)
  assert.doesNotMatch(pro.message, /Upgrade/)
})

test("only steps the run would reach count, the trigger included", () => {
  const graph = chain(["open-url", "act"])
  graph.nodes.push(node("Orphan agent", "agent"))
  assert.deepEqual(reachableSteps(graph), [
    { type: "start", title: "Start" },
    { type: "open-url", title: "open-url 1" },
    { type: "act", title: "act 2" },
  ])
  // An Agent step that isn't connected doesn't block a free run.
  assert.equal(checkRun({ plan: "free", runsToday: 0, graph }).ok, true)

  graph.edges.push(edge("act 2", "Orphan agent"))
  const refused = checkRun({ plan: "free", runsToday: 0, graph })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /The Agent step needs the Pro plan/)
})

test("a graph with a loop is counted whole instead of throwing", () => {
  const graph = chain(["act", "agent"])
  graph.edges.push(edge("agent 2", "act 1"))
  assert.equal(reachableSteps(graph).length, 3)
  assert.equal(checkRun({ plan: "free", runsToday: 0, graph }).ok, false)
})

test("oversized graphs are refused whatever the plan", () => {
  assert.equal(graphSizeProblem(chain(["open-url", "extract"])), undefined)

  const many = chain(Array.from({ length: MAX_GRAPH_NODES }, () => "act"))
  assert.match(graphSizeProblem(many), /has 251 steps.*can have is 250/)
  const refused = checkRun({ plan: "pro", runsToday: 0, graph: many })
  assert.equal(refused.ok, false)
  assert.match(refused.message, /251 steps/)

  const wired = chain(["act"])
  wired.edges = Array.from({ length: MAX_GRAPH_EDGES + 1 }, (_, i) =>
    edge("Start", `x${i}`)
  )
  assert.match(graphSizeProblem(wired), /1001 connections/)

  const heavy = chain(["act"])
  heavy.nodes[1].data.values.instruction = "é".repeat(MAX_GRAPH_BYTES / 2)
  assert.match(
    graphSizeProblem(heavy),
    /too much text \(\d+ KB, and the limit is 400 KB\)/
  )

  for (const broken of [null, {}, { nodes: "x", edges: [] }, { nodes: [] }]) {
    assert.match(graphSizeProblem(broken), /couldn't be read/)
  }
})

test("DEV_PLAN picks the plan, but never in production", () => {
  assert.equal(devPlanOverride({ DEV_PLAN: "pro" }), "pro")
  assert.equal(
    devPlanOverride({ NODE_ENV: "development", DEV_PLAN: "free" }),
    "free"
  )
  assert.equal(devPlanOverride({ NODE_ENV: "test", DEV_PLAN: " PRO " }), "pro")
  assert.equal(devPlanOverride({ NODE_ENV: "development" }), undefined)
  assert.equal(
    devPlanOverride({ NODE_ENV: "development", DEV_PLAN: "team" }),
    undefined
  )
  assert.equal(
    devPlanOverride({ NODE_ENV: "production", DEV_PLAN: "pro" }),
    undefined
  )
  assert.equal(
    devPlanOverride({ NODE_ENV: "production", DEV_PLAN: "free" }),
    undefined
  )
})

test("the plan is read from a Clerk subscription's items", () => {
  const now = 1_800_000_000_000
  const item = (status, slug, extra = {}) => ({
    object: "commerce_subscription_item",
    status,
    plan: { slug },
    period_end: null,
    ...extra,
  })
  const plan = (...items) =>
    planFromSubscription({ status: "active", subscription_items: items }, now)

  assert.equal(plan(item("active", "pro")), "pro")
  assert.equal(plan(item("active", "org:pro")), "pro")
  assert.equal(plan(item("active", "free_org")), "free")
  // A payment failed and is being retried: still Pro.
  assert.equal(plan(item("past_due", "pro")), "pro")
  // Canceled, but the paid period isn't over yet.
  assert.equal(
    plan(
      item("canceled", "pro", { period_end: now + 86_400_000 }),
      item("upcoming", "free_org")
    ),
    "pro"
  )
  assert.equal(plan(item("canceled", "pro", { period_end: now - 1 })), "free")
  assert.equal(plan(item("canceled", "pro")), "free")
  for (const status of [
    "ended",
    "upcoming",
    "incomplete",
    "abandoned",
    "expired",
  ]) {
    assert.equal(plan(item(status, "pro")), "free", status)
  }
  assert.equal(plan(item("ended", "pro"), item("active", "free_org")), "free")
  assert.equal(plan(), "free")

  // Anything that isn't a subscription is the free plan.
  for (const odd of [null, undefined, "pro", {}, { subscription_items: "x" }]) {
    assert.equal(planFromSubscription(odd, now), "free")
  }
  assert.equal(
    planFromSubscription(
      { subscription_items: [null, { status: "active" }] },
      now
    ),
    "free"
  )
})

test("the day for quotas starts at midnight UTC", () => {
  assert.equal(
    startOfUtcDay(new Date("2026-12-01T23:59:59.999+05:30")).toISOString(),
    "2026-12-01T00:00:00.000Z"
  )
  assert.equal(
    startOfUtcDay(new Date("2026-12-02T00:00:00.000Z")).toISOString(),
    "2026-12-02T00:00:00.000Z"
  )
})

// The registry's entries as text: [type, source of the entry].
async function registryEntries() {
  const source = await readFile(
    new URL("../features/workflows/nodes/nodes-registery.ts", import.meta.url),
    "utf8"
  )
  const start = source.indexOf("export const nodeRegistry = {")
  const end = source.indexOf("} satisfies Record<string, NodeDefinition>")
  assert.ok(start > 0 && end > start)
  return source
    .slice(start, end)
    .split(/\n  (?="?[\w-]+"?: \{\n)/)
    .slice(1)
    .map((entry) => [entry.match(/^"?([\w-]+)"?:/)[1], entry])
}

test("the registry's Pro steps and PRO_NODE_TYPES agree", async () => {
  const entries = await registryEntries()
  assert.ok(entries.length >= 8)

  const marked = entries
    .filter(([, entry]) => /\n    plan: "pro",\n/.test(entry))
    .map(([type]) => type)
  assert.deepEqual(marked.sort(), [...PRO_NODE_TYPES].sort())

  // The refusal names the step the way the editor does.
  for (const [type, entry] of entries) {
    if (!PRO_NODE_TYPES.includes(type)) continue
    assert.equal(entry.match(/\n    label: "(.+)",\n/)[1], stepTypeLabel(type))
  }
})
