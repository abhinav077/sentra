import assert from "node:assert/strict"
import test from "node:test"

import {
  formatDuration,
  getAncestors,
  getExecutionOrder,
  resolveTemplate,
} from "../features/workflows/lib/execution.ts"

const node = (id, kind = "action", title = id) => ({
  id,
  type: "step",
  position: { x: 0, y: 0 },
  data: { type: kind === "trigger" ? "start" : "act", kind, title, values: {} },
})
const edge = (source, target) => ({ id: `${source}-${target}`, source, target })

test("execution order follows edges from the trigger and skips orphans", () => {
  const graph = {
    nodes: [
      node("c"),
      node("start", "trigger"),
      node("a"),
      node("b"),
      node("orphan"),
    ],
    edges: [edge("start", "a"), edge("a", "b"), edge("a", "c"), edge("b", "c")],
  }
  assert.deepEqual(getExecutionOrder(graph), ["start", "a", "b", "c"])
})

test("execution order rejects connections that go in a circle", () => {
  const graph = {
    nodes: [node("start", "trigger"), node("a"), node("b")],
    edges: [edge("start", "a"), edge("a", "b"), edge("b", "a")],
  }
  assert.throws(() => getExecutionOrder(graph), /circle/)
})

test("ancestors include every upstream node", () => {
  const graph = {
    nodes: [node("start", "trigger"), node("a"), node("b"), node("c")],
    edges: [edge("start", "a"), edge("a", "b"), edge("c", "b")],
  }
  assert.deepEqual(
    new Set(getAncestors(graph, "b")),
    new Set(["a", "start", "c"])
  )
})

test("templates resolve references to upstream outputs", () => {
  const outputs = new Map([
    ["Open URL 1", { url: "https://example.com", title: "Example" }],
    ["Extract 1", { data: { price: 9 } }],
  ])
  assert.equal(
    resolveTemplate("{{Open URL 1.title}} at {{ Open URL 1.url }}", outputs),
    "Example at https://example.com"
  )
  assert.equal(
    resolveTemplate("{{Extract 1.data}}", outputs),
    '{\n  "price": 9\n}'
  )
  assert.equal(resolveTemplate("{{Missing.key}}", outputs), "{{Missing.key}}")
})

test("durations are formatted for the logs panel", () => {
  assert.equal(formatDuration(372), "372ms")
  assert.equal(formatDuration(10_500), "10.5s")
  assert.equal(formatDuration(162_800), "2m 42.8s")
})

test("cycle detection blocks loops and self-links", async () => {
  const { wouldCreateCycle } =
    await import("../features/workflows/lib/execution.ts")
  const graph = {
    nodes: [node("start", "trigger"), node("a"), node("b")],
    edges: [edge("start", "a"), edge("a", "b")],
  }
  assert.equal(wouldCreateCycle(graph, "b", "a"), true)
  assert.equal(wouldCreateCycle(graph, "a", "a"), true)
  assert.equal(wouldCreateCycle(graph, "start", "b"), false)
})

test("renaming rewrites references and finds referenced titles", async () => {
  const { renameReferences, getReferencedTitles } =
    await import("../features/workflows/lib/execution.ts")
  assert.equal(
    renameReferences(
      "Go to {{Open URL 1.url}} ({{ Open URL 1.title}})",
      "Open URL 1",
      "Docs"
    ),
    "Go to {{Docs.url}} ({{Docs.title}})"
  )
  assert.deepEqual(getReferencedTitles("{{A.x}} and {{ B 2.y }}"), ["A", "B 2"])
})
