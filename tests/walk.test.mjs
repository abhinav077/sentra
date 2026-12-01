import assert from "node:assert/strict"
import test from "node:test"

import { evaluateCondition } from "../features/workflows/lib/control-flow.ts"
import { planRun } from "../features/workflows/lib/execution.ts"
import { StepInputError } from "../src/trigger/retry.ts"
import { createRunState, walkGraph } from "../src/trigger/walk.ts"

const node = (id, type, values = {}, title = id) => ({
  id,
  type: "step",
  position: { x: 0, y: 0 },
  data: {
    type,
    kind: type === "start" ? "trigger" : "action",
    title,
    values,
  },
})
const edge = (source, target, sourceHandle) => ({
  id: `${source}-${target}`,
  source,
  target,
  sourceHandle,
})
const start = node("start", "start", {}, "Start")

// Runs a graph with stand-in steps: "say" returns its text, "condition" is
// the real comparison, "fail" throws when its `when` field resolves to "yes".
async function run(graph, { limits } = {}) {
  const plan = planRun(graph)
  const state = createRunState(plan)
  const calls = []
  let published = 0
  const result = await walkGraph({
    graph,
    plan,
    state,
    limits,
    hooks: {
      publish: () => (published += 1),
      execute: async (step, values) => {
        calls.push(`${step.id}:${values.text ?? values.left ?? ""}`)
        switch (step.data.type) {
          case "start":
            return { startedAt: "now" }
          case "condition": {
            const outcome = evaluateCondition(
              values.left ?? "",
              values.operator ?? "",
              values.right ?? ""
            )
            if ("error" in outcome) throw new StepInputError(outcome.error)
            return outcome
          }
          case "fail":
            if (values.when === "yes") throw new Error("it broke")
            return { ok: true }
          default:
            return { text: values.text ?? "" }
        }
      },
    },
  })
  const statuses = Object.fromEntries(
    Object.entries(state.steps).map(([id, step]) => [id, step.status])
  )
  return { ...result, state, statuses, calls, published }
}

const branching = (left) => ({
  nodes: [
    start,
    node("check", "condition", { left, operator: "greater", right: "10" }),
    node("yes", "say", { text: "big" }),
    node("no", "say", { text: "small" }),
    node("after-yes", "say", { text: "{{yes.text}}!" }),
    node("merge", "say", { text: "{{yes.text}}{{no.text}}" }),
  ],
  edges: [
    edge("start", "check"),
    edge("check", "yes", "true"),
    edge("check", "no", "false"),
    edge("yes", "after-yes"),
    edge("yes", "merge"),
    edge("no", "merge"),
  ],
})

test("a condition runs the branch it takes and skips the other", async () => {
  const taken = await run(branching("25"))
  assert.equal(taken.failure, undefined)
  assert.deepEqual(taken.statuses, {
    start: "success",
    check: "success",
    yes: "success",
    no: "skipped",
    "after-yes": "success",
    merge: "success",
  })
  assert.equal(taken.state.steps.no.skipReason, "branch")
  assert.deepEqual(taken.state.steps.check.output, { result: true })

  const other = await run(branching("3"))
  assert.deepEqual(other.statuses, {
    start: "success",
    check: "success",
    yes: "skipped",
    no: "success",
    "after-yes": "skipped",
    merge: "success",
  })
  assert.equal(other.state.steps["after-yes"].skipReason, "branch")
})

test("a step after a merge runs once, with the branch that ran filled in", async () => {
  const { outputs, calls } = await run(branching("3"))
  // The skipped branch's reference is left as written.
  assert.equal(outputs.get("merge").text, "{{yes.text}}small")
  assert.equal(calls.filter((call) => call.startsWith("merge")).length, 1)
})

test("a failed condition fails the run and skips what follows", async () => {
  const { failure, statuses, state } = await run(branching("lots"))
  assert.match(failure, /compares numbers/)
  assert.equal(statuses.check, "failed")
  assert.equal(statuses.yes, "skipped")
  assert.equal(statuses.merge, "skipped")
  // Skipped because of the failure, not because of a branch.
  assert.equal(state.steps.yes.skipReason, undefined)
})

// start → list → loop ─each→ check ─true→ keep ─┐
//                     │           └false→ drop ─┴→ note
//                     └done→ report
const looping = (items, extra = {}) => ({
  nodes: [
    start,
    node("list", "say", { text: items }),
    node("loop", "loop", { items: "{{list.text}}", ...extra }, "Loop 1"),
    node("check", "condition", {
      left: "{{Loop 1.price}}",
      operator: "greater",
      right: "10",
    }),
    node("keep", "say", { text: "keep {{Loop 1.name}}" }),
    node("drop", "say", { text: "drop {{Loop 1.name}} #{{Loop 1.index}}" }),
    node("note", "say", { text: "seen {{Loop 1.name}}" }),
    node("report", "say", {
      text: "{{Loop 1.count}} items: {{Loop 1.results}}",
    }),
  ],
  edges: [
    edge("start", "list"),
    edge("list", "loop"),
    edge("loop", "check", "each"),
    edge("check", "keep", "true"),
    edge("check", "drop", "false"),
    edge("keep", "note"),
    edge("drop", "note"),
    edge("loop", "report", "done"),
  ],
})

const books = JSON.stringify([
  { name: "A", price: 5 },
  { name: "B", price: 50 },
  { name: "C", price: 7 },
])

test("a loop runs its body once per item, with a condition inside", async () => {
  const { failure, state, calls, outputs } = await run(looping(books))
  assert.equal(failure, undefined)
  assert.deepEqual(
    calls.filter((call) => /^(keep|drop|note)/.test(call)),
    [
      "drop:drop A #1",
      "note:seen A",
      "keep:keep B",
      "note:seen B",
      "drop:drop C #3",
      "note:seen C",
    ]
  )

  // Each body step has one record per pass; its own fields are the last pass.
  const { keep, drop, note, loop } = state.steps
  assert.deepEqual(
    keep.passes.map((pass) => pass.status),
    ["skipped", "success", "skipped"]
  )
  assert.equal(keep.passes[0].skipReason, "branch")
  assert.deepEqual(keep.passes[1].output, { text: "keep B" })
  assert.equal(keep.status, "skipped")
  assert.equal(keep.output, undefined)
  assert.deepEqual(
    drop.passes.map((pass) => pass.status),
    ["success", "skipped", "success"]
  )
  assert.deepEqual(drop.output, { text: "drop C #3" })
  assert.equal(note.passes.length, 3)
  assert.equal(note.loop, "loop")

  // The loop itself: a label per item, then the count and each pass's result.
  assert.deepEqual(loop.items, ["A · 5", "B · 50", "C · 7"])
  assert.equal(loop.status, "success")
  assert.equal(loop.progress, undefined)
  assert.deepEqual(loop.output, {
    count: 3,
    results: [{ text: "seen A" }, { text: "seen B" }, { text: "seen C" }],
  })
  assert.equal(outputs.get("Loop 1").count, 3)
})

test("the steps after a loop run once, with its count and results", async () => {
  const { calls, statuses, outputs } = await run(looping(books))
  assert.equal(calls.filter((call) => call.startsWith("report")).length, 1)
  assert.equal(statuses.report, "success")
  assert.match(outputs.get("report").text, /^3 items: \[/)
  assert.match(outputs.get("report").text, /"text": "seen C"/)
  // It comes after every pass.
  assert.equal(calls.at(-1).split(":")[0], "report")
})

test("an empty list skips the body and carries on from Done", async () => {
  const { failure, statuses, state, outputs } = await run(looping("[]"))
  assert.equal(failure, undefined)
  assert.equal(statuses.loop, "success")
  assert.deepEqual(state.steps.loop.output, { count: 0, results: [] })
  for (const id of ["check", "keep", "drop", "note"]) {
    assert.equal(statuses[id], "skipped")
    assert.equal(state.steps[id].skipReason, "no-items")
  }
  assert.equal(statuses.report, "success")
  assert.equal(outputs.get("report").text, "0 items: []")
})

test("lines of text are looped over, and Max items takes the first", async () => {
  const graph = {
    nodes: [
      start,
      node("loop", "loop", { items: "a\nb\nc", limit: "2" }, "Loop 1"),
      node("echo", "say", { text: "{{Loop 1.index}}={{Loop 1.item}}" }),
    ],
    edges: [edge("start", "loop"), edge("loop", "echo", "each")],
  }
  const { calls, state } = await run(graph)
  assert.deepEqual(calls.slice(1), ["echo:1=a", "echo:2=b"])
  assert.deepEqual(state.steps.loop.output, {
    count: 2,
    results: [{ text: "1=a" }, { text: "2=b" }],
  })
})

test("a failure inside a pass fails the run and names the pass", async () => {
  const graph = {
    nodes: [
      start,
      node(
        "loop",
        "loop",
        { items: '[{"bad":"no"},{"bad":"yes"},{"bad":"no"}]' },
        "Loop 1"
      ),
      node("risky", "fail", { when: "{{Loop 1.bad}}" }, "Risky"),
      node("then", "say", { text: "after {{Loop 1.index}}" }),
      node("done", "say", { text: "finished" }),
    ],
    edges: [
      edge("start", "loop"),
      edge("loop", "risky", "each"),
      edge("risky", "then"),
      edge("loop", "done", "done"),
    ],
  }
  const { failure, statuses, state, calls } = await run(graph)
  assert.equal(failure, "Pass 2 of 3 failed at Risky: it broke")
  assert.deepEqual(statuses, {
    start: "success",
    loop: "failed",
    risky: "failed",
    then: "skipped",
    done: "skipped",
  })
  assert.equal(state.steps.loop.error, failure)
  assert.deepEqual(state.steps.loop.progress, { pass: 2, total: 3 })
  assert.equal(state.steps.risky.error, "it broke")
  assert.deepEqual(
    state.steps.risky.passes.map((pass) => pass.status),
    ["success", "failed"]
  )
  assert.deepEqual(
    state.steps.then.passes.map((pass) => pass.status),
    ["success", "skipped"]
  )
  // The third pass never started.
  assert.equal(calls.filter((call) => call.startsWith("risky")).length, 2)
})

test("a loop on a branch that isn't taken is skipped with its body", async () => {
  const graph = {
    nodes: [
      start,
      node("check", "condition", { left: "", operator: "not-empty" }),
      node("loop", "loop", { items: "a\nb" }, "Loop 1"),
      node("body", "say", { text: "x" }),
      node("else", "say", { text: "nothing to do" }),
    ],
    edges: [
      edge("start", "check"),
      edge("check", "loop", "true"),
      edge("loop", "body", "each"),
      edge("check", "else", "false"),
    ],
  }
  const { statuses, state, failure } = await run(graph)
  assert.equal(failure, undefined)
  assert.deepEqual(statuses, {
    start: "success",
    check: "success",
    loop: "skipped",
    body: "skipped",
    else: "success",
  })
  assert.equal(state.steps.body.skipReason, "branch")
})

test("every executed step counts against the run's step limit", async () => {
  // Start, list and loop are 3; each pass runs check, keep or drop, note.
  const within = await run(looping(books), { limits: { maxSteps: 13 } })
  assert.equal(within.failure, undefined)

  const over = await run(looping(books), { limits: { maxSteps: 8 } })
  assert.match(over.failure, /Pass 2 of 3 failed.*limit of 8 steps/)
  assert.equal(over.statuses.loop, "failed")
  assert.equal(over.statuses.report, "skipped")
})

test("a list that is too long, or isn't a list, fails the Loop step", async () => {
  const many = JSON.stringify(Array.from({ length: 101 }, (_, i) => i))
  const tooLong = await run(looping(many))
  assert.match(tooLong.failure, /101 items.*Max items/)
  assert.equal(tooLong.statuses.loop, "failed")
  assert.equal(tooLong.statuses.check, "skipped")
  assert.equal(tooLong.statuses.report, "skipped")

  const badLimit = await run(looping(books, { limit: "many" }))
  assert.match(badLimit.failure, /whole number/)
})

test("a long loop keeps its pass records small", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ name: `row ${i}` }))
  const graph = {
    nodes: [
      start,
      node("loop", "loop", { items: JSON.stringify(rows) }, "Loop 1"),
      node("big", "say", { text: "z".repeat(20_000) }),
    ],
    edges: [edge("start", "loop"), edge("loop", "big", "each")],
  }
  const { state, published } = await run(graph)
  const { big, loop } = state.steps
  assert.equal(big.passes.length, 100)
  assert.equal(big.passes[0].truncated, true)
  assert.ok(JSON.stringify(big.passes).length < 120_000)
  // The latest pass is kept whole, and so is what later steps receive.
  assert.equal(big.output.text.length, 20_000)
  assert.equal(loop.truncated, true)
  assert.ok(JSON.stringify(loop.output).length <= 50_000)
  assert.ok(published > 200)
})
