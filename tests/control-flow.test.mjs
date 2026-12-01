import assert from "node:assert/strict"
import test from "node:test"

import {
  evaluateCondition,
  itemLabel,
  limitLoopItems,
  loopItemOutputs,
  parseLoopItems,
  toNumber,
} from "../features/workflows/lib/control-flow.ts"
import {
  checkControlFlow,
  compactValue,
  edgeBranch,
  fitRunState,
  freeBranch,
  indexGraph,
  isStepLive,
  planRun,
  stepAtPass,
} from "../features/workflows/lib/execution.ts"

const node = (id, type = "act", title = id) => ({
  id,
  type: "step",
  position: { x: 0, y: 0 },
  data: {
    type,
    kind: type === "start" ? "trigger" : "action",
    title,
    values: {},
  },
})
const edge = (source, target, sourceHandle) => ({
  id: `${source}-${target}`,
  source,
  target,
  sourceHandle,
})
const start = node("start", "start", "Start")

test("an edge without a handle leaves a branching step from its first output", () => {
  assert.equal(edgeBranch({ sourceHandle: "false" }, "condition"), "false")
  assert.equal(edgeBranch({ sourceHandle: null }, "condition"), "true")
  assert.equal(edgeBranch({ sourceHandle: "bogus" }, "loop"), "each")
  assert.equal(edgeBranch({ sourceHandle: "done" }, "loop"), "done")
  assert.equal(edgeBranch({ sourceHandle: "true" }, "act"), undefined)
})

test("freeBranch picks the output nothing is connected to yet", () => {
  const edges = [edge("c", "a", "true")]
  assert.equal(freeBranch([], "c", "condition"), "true")
  assert.equal(freeBranch(edges, "c", "condition"), "false")
  assert.equal(
    freeBranch([...edges, edge("c", "b", "false")], "c", "condition"),
    "true"
  )
  assert.equal(freeBranch([edge("l", "a")], "l", "loop"), "done")
  assert.equal(freeBranch(edges, "c", "act"), undefined)
})

// start → fetch → loop ─each→ open → check ─true→ save
//                      │                   └false→ skip ─┐
//                      │                    save ────────┴→ log
//                      └done→ email
const loopGraph = {
  nodes: [
    start,
    node("fetch"),
    node("loop", "loop", "Loop 1"),
    node("email"),
    node("log"),
    node("save"),
    node("skip"),
    node("check", "condition", "Check"),
    node("open"),
  ],
  edges: [
    edge("start", "fetch"),
    edge("fetch", "loop"),
    edge("loop", "open", "each"),
    edge("open", "check"),
    edge("check", "save", "true"),
    edge("check", "skip", "false"),
    edge("save", "log"),
    edge("skip", "log"),
    edge("loop", "email", "done"),
  ],
}

test("planRun separates the main flow from a loop's body", () => {
  const plan = planRun(loopGraph)
  assert.deepEqual(plan.main, ["start", "fetch", "loop", "email"])
  assert.deepEqual(plan.bodies, {
    loop: ["open", "check", "save", "skip", "log"],
  })
  assert.deepEqual(plan.order, [
    "start",
    "fetch",
    "loop",
    "open",
    "check",
    "save",
    "skip",
    "log",
    "email",
  ])
  assert.equal(plan.loopOf.log, "loop")
  assert.equal(plan.loopOf.email, undefined)
  assert.deepEqual(checkControlFlow(loopGraph), [])
})

test("planRun leaves a graph without loops as one main flow", () => {
  const graph = {
    nodes: [start, node("a"), node("c", "condition"), node("b")],
    edges: [edge("start", "a"), edge("a", "c"), edge("c", "b", "false")],
  }
  const plan = planRun(graph)
  assert.deepEqual(plan.main, ["start", "a", "c", "b"])
  assert.deepEqual(plan.order, plan.main)
  assert.deepEqual(plan.bodies, {})
  assert.throws(
    () =>
      planRun({
        nodes: graph.nodes,
        edges: [...graph.edges, edge("b", "a")],
      }),
    /circle/
  )
})

test("a loop with nothing on For each is reported", () => {
  const issues = checkControlFlow({
    nodes: [start, node("loop", "loop", "Loop 1"), node("after")],
    edges: [edge("start", "loop"), edge("loop", "after", "done")],
  })
  assert.equal(issues.length, 1)
  assert.equal(issues[0].nodeId, "loop")
  assert.match(issues[0].message, /Loop 1 has nothing to repeat/)
})

test("a body that is also reached from outside the loop is reported", () => {
  const leak = checkControlFlow({
    nodes: [
      start,
      node("fetch", "act", "Fetch"),
      node("loop", "loop", "Loop 1"),
      node("body", "act", "Save row"),
    ],
    edges: [
      edge("start", "fetch"),
      edge("fetch", "loop"),
      edge("loop", "body", "each"),
      edge("fetch", "body"),
    ],
  })
  assert.equal(leak.length, 1)
  assert.equal(leak[0].nodeId, "body")
  assert.match(
    leak[0].message,
    /Save row repeats inside Loop 1, but Fetch, which is outside the loop/
  )

  // "Done" joining the body further down is the same mistake.
  const merge = checkControlFlow({
    nodes: [
      start,
      node("loop", "loop", "Loop 1"),
      node("body", "act", "Body"),
      node("after", "act", "After"),
      node("end", "act", "End"),
    ],
    edges: [
      edge("start", "loop"),
      edge("loop", "body", "each"),
      edge("loop", "after", "done"),
      edge("body", "end"),
      edge("after", "end"),
    ],
  })
  assert.equal(merge.length, 1)
  assert.match(merge[0].message, /End repeats inside Loop 1, but After/)

  const both = checkControlFlow({
    nodes: [start, node("loop", "loop", "Loop 1"), node("a", "act", "A")],
    edges: [
      edge("start", "loop"),
      edge("loop", "a", "each"),
      { ...edge("loop", "a", "done"), id: "second" },
    ],
  })
  assert.match(both[0].message, /A is connected to both outputs of Loop 1/)
})

test("a loop inside a loop is reported, two loops in a row are fine", () => {
  const nested = checkControlFlow({
    nodes: [
      start,
      node("outer", "loop", "Loop 1"),
      node("inner", "loop", "Loop 2"),
      node("leaf"),
    ],
    edges: [
      edge("start", "outer"),
      edge("outer", "inner", "each"),
      edge("inner", "leaf", "each"),
    ],
  })
  assert.equal(nested.length, 1)
  assert.match(nested[0].message, /Loop 2 is inside Loop 1/)

  const chained = {
    nodes: [
      start,
      node("first", "loop", "Loop 1"),
      node("a"),
      node("second", "loop", "Loop 2"),
      node("b"),
    ],
    edges: [
      edge("start", "first"),
      edge("first", "a", "each"),
      edge("first", "second", "done"),
      edge("second", "b", "each"),
    ],
  }
  assert.deepEqual(checkControlFlow(chained), [])
  assert.deepEqual(planRun(chained).bodies, { first: ["a"], second: ["b"] })
  assert.deepEqual(planRun(chained).order, [
    "start",
    "first",
    "a",
    "second",
    "b",
  ])
})

test("a step is live when one connection into it was taken", () => {
  const graph = {
    nodes: [
      start,
      node("check", "condition"),
      node("yes"),
      node("no"),
      node("merge"),
    ],
    edges: [
      edge("start", "check"),
      edge("check", "yes", "true"),
      edge("check", "no", "false"),
      edge("yes", "merge"),
      edge("no", "merge"),
    ],
  }
  const index = indexGraph(graph)
  const outcomes = new Map([
    ["start", { status: "success" }],
    ["check", { status: "success", branch: "false" }],
  ])
  assert.equal(isStepLive(index, "start", new Map()), true)
  assert.equal(isStepLive(index, "check", outcomes), true)
  assert.equal(isStepLive(index, "yes", outcomes), false)
  assert.equal(isStepLive(index, "no", outcomes), true)
  outcomes.set("yes", { status: "skipped" })
  outcomes.set("no", { status: "success" })
  assert.equal(isStepLive(index, "merge", outcomes), true)
  outcomes.set("no", { status: "failed" })
  assert.equal(isStepLive(index, "merge", outcomes), false)
})

test("conditions compare text loosely and numbers as numbers", () => {
  const check = (left, operator, right = "") =>
    evaluateCondition(left, operator, right)
  assert.deepEqual(check(" Hello ", "equals", "hello"), { result: true })
  assert.deepEqual(check("10", "equals", "10.0"), { result: true })
  assert.deepEqual(check("10", "", "10"), { result: true })
  assert.deepEqual(check("a", "not-equals", "b"), { result: true })
  assert.deepEqual(check("In Stock (3)", "contains", "in stock"), {
    result: true,
  })
  assert.deepEqual(check("Sold out", "not-contains", "in stock"), {
    result: true,
  })
  assert.deepEqual(check("$1,299.50", "greater", "1000"), { result: true })
  assert.deepEqual(check("9", "greater", "10"), { result: false })
  assert.deepEqual(check("12%", "less", "20"), { result: true })
  assert.deepEqual(check("  ", "empty"), { result: true })
  assert.deepEqual(check("[]", "empty"), { result: true })
  assert.deepEqual(check("null", "not-empty"), { result: false })
  assert.deepEqual(check("x", "not-empty"), { result: true })
  assert.match(check("cheap", "greater", "5").error, /left value is "cheap"/)
  assert.match(check("5", "less", "").error, /right value is empty/)
  assert.match(check("5", "matches", "5").error, /not a comparison/)
  assert.equal(toNumber("1,2"), NaN)
  assert.equal(toNumber("-3.5e2"), -350)
})

test("loop items come from JSON lists, wrapped lists or lines", () => {
  assert.deepEqual(parseLoopItems(""), [])
  assert.deepEqual(parseLoopItems('[{"a":1},{"a":2}]'), [{ a: 1 }, { a: 2 }])
  assert.deepEqual(parseLoopItems('{"count":2,"results":["x","y"]}'), [
    "x",
    "y",
  ])
  assert.deepEqual(parseLoopItems('{"a":1}'), [{ a: 1 }])
  assert.deepEqual(parseLoopItems("one\n\n two \nthree"), [
    "one",
    "two",
    "three",
  ])
  assert.deepEqual(parseLoopItems("1. First\n2. Second"), ["First", "Second"])
  assert.deepEqual(parseLoopItems("- a\nplain"), ["- a", "plain"])
  assert.deepEqual(parseLoopItems("[not json\nline"), ["[not json", "line"])
})

test("loops are capped, and Max items takes the first ones", () => {
  const many = Array.from({ length: 150 }, (_, i) => i)
  assert.deepEqual(limitLoopItems([1, 2, 3], ""), { items: [1, 2, 3] })
  assert.deepEqual(limitLoopItems([1, 2, 3], " 2 "), { items: [1, 2] })
  assert.equal(limitLoopItems(many, "100").items.length, 100)
  assert.match(limitLoopItems(many, "").error, /150 items.*at most 100/)
  assert.match(limitLoopItems(many, "500").error, /at most 100/)
  assert.match(limitLoopItems([1], "two").error, /whole number/)
  assert.match(limitLoopItems([1], "0").error, /whole number/)
})

test("a pass exposes the item, its number and a row's fields", () => {
  assert.deepEqual(loopItemOutputs("https://a.test", 2), {
    item: "https://a.test",
    index: 2,
  })
  assert.deepEqual(
    loopItemOutputs({ title: "Book", "bad key": 1, index: 9 }, 1),
    {
      title: "Book",
      item: { title: "Book", "bad key": 1, index: 9 },
      index: 1,
    }
  )
  assert.equal(itemLabel({ title: "Book", price: 9, tags: ["x"] }), "Book · 9")
  assert.equal(itemLabel("x".repeat(100)).length, 60)
  assert.equal(itemLabel(42), "42")
})

test("compactValue cuts long text and long lists, and says so", () => {
  assert.deepEqual(compactValue({ a: 1 }, 100), {
    value: { a: 1 },
    truncated: false,
  })
  const text = compactValue("x".repeat(500), 50)
  assert.equal(text.truncated, true)
  assert.ok(text.value.length <= 50 && text.value.endsWith("…"))

  const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, name: "row" }))
  const table = compactValue({ extraction: rows, url: "https://a.test" }, 1000)
  assert.equal(table.truncated, true)
  assert.equal(table.value.url, "https://a.test")
  assert.ok(table.value.extraction.length < 200)
  // Rows stay whole, so the output is still a table.
  assert.deepEqual(table.value.extraction[0], { id: 0, name: "row" })
  assert.ok(JSON.stringify(table.value).length <= 1000)
  assert.deepEqual(compactValue(undefined, 10), {
    value: undefined,
    truncated: false,
  })
})

test("fitRunState shortens outputs until the state fits", () => {
  const big = "y".repeat(40_000)
  const state = {
    order: ["a", "b"],
    steps: {
      a: { status: "success", output: { text: big }, durationMs: 5 },
      b: {
        status: "success",
        loop: "l",
        output: { text: big },
        passes: Array.from({ length: 20 }, () => ({
          status: "success",
          output: { text: big.slice(0, 3000) },
        })),
      },
    },
  }
  assert.equal(fitRunState(state, 1_000_000), state)

  const fitted = fitRunState(state, 30_000)
  assert.ok(JSON.stringify(fitted).length <= 30_000)
  assert.equal(fitted.steps.a.truncated, true)
  assert.equal(fitted.steps.a.durationMs, 5)
  assert.equal(fitted.steps.b.passes.length, 20)
  assert.equal(fitted.steps.b.passes[0].truncated, true)

  const tiny = fitRunState(state, 300)
  assert.deepEqual(tiny.steps.a, {
    status: "success",
    startedAt: undefined,
    durationMs: 5,
    error: undefined,
    loop: undefined,
    skipReason: undefined,
    truncated: true,
  })
})

test("stepAtPass shows an earlier pass, or the step itself for the latest", () => {
  const step = {
    status: "failed",
    error: "boom",
    hasScreenshot: true,
    loop: "l",
    passes: [
      { status: "success", output: { n: 1 }, durationMs: 3 },
      { status: "skipped", skipReason: "branch" },
      { status: "failed", error: "boom" },
    ],
  }
  assert.equal(stepAtPass(step, undefined), step)
  assert.equal(stepAtPass(step, 2), step)
  const first = stepAtPass(step, 0)
  assert.equal(first.status, "success")
  assert.deepEqual(first.output, { n: 1 })
  assert.equal(first.hasScreenshot, undefined)
  assert.equal(first.error, undefined)
  assert.equal(first.passes, step.passes)
  assert.equal(stepAtPass(step, 1).skipReason, "branch")
  assert.equal(stepAtPass({ status: "success" }, 0).status, "success")
})
