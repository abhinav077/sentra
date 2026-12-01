import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import {
  cleanGraph,
  cleanLabel,
  countSteps,
  describeSource,
  MAX_AUTO_VERSIONS,
  MAX_VERSION_LABEL,
  sameGraph,
  stepCountLabel,
  versionsToPrune,
  versionTitle,
} from "../features/versions/lib.ts"

const node = (id, type, title, values = {}, position = { x: 0, y: 0 }) => ({
  id,
  type: "step",
  position,
  data: { type, kind: type === "start" ? "trigger" : "action", title, values },
})

const graph = () => ({
  nodes: [
    node("start", "start", "Start"),
    node(
      "open",
      "open-url",
      "Open",
      { url: "https://example.com" },
      {
        x: 360,
        y: 0,
      }
    ),
    node(
      "read",
      "extract",
      "Read",
      { instruction: "The heading", fields: "" },
      { x: 720, y: 12.5 }
    ),
  ],
  edges: [
    { id: "start->open", source: "start", target: "open", type: "workflow" },
    { id: "open->read", source: "open", target: "read", type: "workflow" },
  ],
})

test("a graph equals itself after a trip through Postgres jsonb", () => {
  const saved = graph()
  // jsonb reorders keys and drops undefined values.
  const reordered = {
    edges: saved.edges.map(({ type, target, source, id }) => ({
      type,
      target,
      source,
      id,
    })),
    nodes: saved.nodes.map(({ data, position, type, id }) => ({
      data: {
        values: Object.fromEntries(Object.entries(data.values).reverse()),
        title: data.title,
        kind: data.kind,
        type: data.type,
      },
      position: { y: position.y, x: position.x },
      type,
      id,
    })),
  }
  assert.ok(sameGraph(saved, reordered))
  assert.ok(sameGraph(saved, JSON.parse(JSON.stringify(saved))))
})

test("UI-only fields, list order and empty handles don't make a graph different", () => {
  const a = graph()
  const b = graph()
  b.nodes = b.nodes
    .map((item) => ({
      ...item,
      selected: true,
      dragging: false,
      measured: { width: 260, height: 90 },
    }))
    .reverse()
  b.edges = b.edges
    .map((edge) => ({
      ...edge,
      selected: true,
      sourceHandle: null,
      targetHandle: undefined,
      type: "avoiding",
    }))
    .reverse()
  assert.ok(sameGraph(a, b))
})

test("a changed value, title, position, step or connection makes a graph different", () => {
  const base = graph()
  const changed = [
    (g) => (g.nodes[1].data.values.url = "https://example.org"),
    (g) => (g.nodes[2].data.title = "Read it"),
    (g) => (g.nodes[2].position.x += 1),
    (g) => g.nodes.push(node("more", "act", "Click")),
    (g) => g.nodes.pop(),
    (g) => g.edges.pop(),
    (g) => (g.edges[1].source = "start"),
    (g) => (g.edges[1].sourceHandle = "true"),
    (g) => (g.nodes[2].data.values.extra = ""),
  ]
  for (const [index, change] of changed.entries()) {
    const other = graph()
    change(other)
    assert.equal(sameGraph(base, other), false, `change ${index}`)
  }
})

test("steps are counted without the trigger", () => {
  assert.equal(countSteps(graph()), 2)
  assert.equal(
    countSteps({ nodes: [node("start", "start", "Start")], edges: [] }),
    0
  )
  assert.equal(stepCountLabel(0), "No steps")
  assert.equal(stepCountLabel(1), "1 step")
  assert.equal(stepCountLabel(12), "12 steps")
})

test("a version's name is trimmed, kept on one line and capped", () => {
  assert.equal(cleanLabel("  Before  the\n redesign "), "Before the redesign")
  assert.equal(cleanLabel("   "), null)
  assert.equal(cleanLabel(undefined), null)
  assert.equal(cleanLabel(null), null)
  assert.equal(cleanLabel("x".repeat(500)).length, MAX_VERSION_LABEL)

  assert.equal(versionTitle({ label: "Launch" }), "Launch")
  assert.equal(versionTitle({ label: null }), "Untitled version")
  assert.equal(versionTitle({ label: "  " }), "Untitled version")
})

test("the list says how each version was created", () => {
  assert.equal(describeSource("manual", "Ada"), "Saved by Ada")
  assert.equal(describeSource("manual"), "Saved")
  assert.equal(describeSource("auto", "Ada"), "Saved automatically")
  assert.equal(describeSource("restore", "Ada"), "Restored by Ada")
  assert.equal(describeSource("restore"), "Restored")
})

const version = (id, source, minutesAgo, label = null) => ({
  id,
  source,
  label,
  createdAt: new Date(Date.UTC(2026, 11, 1, 12, 0) - minutesAgo * 60_000),
})

test("pruning removes only the oldest unnamed automatic versions", () => {
  const versions = [
    version("auto-new", "auto", 1),
    version("manual-old", "manual", 500),
    version("auto-mid", "auto", 10),
    version("auto-named", "auto", 300, "Keep me"),
    version("restore-old", "restore", 400),
    version("auto-old", "auto", 100),
    version("auto-oldest", "auto", 200),
  ]

  assert.deepEqual(versionsToPrune(versions, 2), ["auto-old", "auto-oldest"])
  assert.deepEqual(versionsToPrune(versions, 4), [])
  assert.deepEqual(versionsToPrune(versions, 0), [
    "auto-new",
    "auto-mid",
    "auto-old",
    "auto-oldest",
  ])
  assert.deepEqual(versionsToPrune([], 2), [])
})

test("pruning keeps the newest automatic versions by default", () => {
  const versions = Array.from({ length: MAX_AUTO_VERSIONS + 3 }, (_, index) =>
    version(`auto-${index}`, "auto", index)
  )
  // Dates may arrive as strings; the order must not depend on the input order.
  const shuffled = [...versions]
    .reverse()
    .map((item) => ({ ...item, createdAt: item.createdAt.toISOString() }))

  assert.deepEqual(versionsToPrune(shuffled), [
    `auto-${MAX_AUTO_VERSIONS}`,
    `auto-${MAX_AUTO_VERSIONS + 1}`,
    `auto-${MAX_AUTO_VERSIONS + 2}`,
  ])
})

test("a graph from the browser is checked and stripped of UI-only fields", () => {
  const dirty = graph()
  dirty.nodes[1].selected = true
  dirty.nodes[1].measured = { width: 260, height: 90 }
  dirty.edges[0].selected = true

  const cleaned = cleanGraph(dirty)
  assert.ok(cleaned)
  assert.deepEqual(Object.keys(cleaned.nodes[1]), [
    "id",
    "type",
    "position",
    "data",
  ])
  assert.equal("selected" in cleaned.edges[0], false)
  assert.ok(sameGraph(cleaned, graph()))

  assert.equal(cleanGraph(null), undefined)
  assert.equal(cleanGraph("graph"), undefined)
  assert.equal(cleanGraph({ nodes: [], edges: [] }), undefined)
  assert.equal(cleanGraph({ nodes: [{ id: 1 }], edges: [] }), undefined)
  assert.equal(
    cleanGraph({ nodes: graph().nodes, edges: [{ id: "e" }] }),
    undefined
  )
  assert.equal(
    cleanGraph({
      nodes: Array.from({ length: 501 }, (_, i) => node(`n${i}`, "act", "A")),
      edges: [],
    }),
    undefined
  )
  const huge = graph()
  huge.nodes[1].data.values.url = "x".repeat(1_100_000)
  assert.equal(cleanGraph(huge), undefined)
})

test("a run saves an automatic version after responding", async () => {
  const action = await readFile(
    new URL("../features/workflows/action.ts", import.meta.url),
    "utf8"
  )
  assert.match(
    action,
    /export async function runWorkflowAction\([\s\S]*?await startWorkflowRun\([\s\S]*?after\(\(\) =>\s*saveAutoVersion\(\{ orgId, workflowId, graph, createdBy: userId \}\)[\s\S]*?return \{ ok: true, runId: started\.runId \}/
  )
})

test("restoring goes through the live canvas and backs it up first", async () => {
  const dialog = await readFile(
    new URL(
      "../features/workflows/components/versions-dialog.tsx",
      import.meta.url
    ),
    "utf8"
  )
  const actions = await readFile(
    new URL("../features/versions/actions.ts", import.meta.url),
    "utf8"
  )

  assert.match(
    dialog,
    /startRestoreAction\([\s\S]*?await applyGraph\(result\.graph, \{ keepLayout: true \}\)[\s\S]*?finishRestoreAction\(/
  )
  assert.match(
    actions,
    /export async function startRestoreAction\([\s\S]*?await saveAutoVersion\(\{[\s\S]*?graph: current,[\s\S]*?return \{ ok: true, graph: version\.graph/
  )
  // Every action checks the workflow belongs to the caller's org.
  const exported = actions.match(/export async function \w+/g) ?? []
  const checked = actions.match(/await requireWorkflow\(workflowId\)/g) ?? []
  assert.equal(exported.length, 6)
  assert.equal(checked.length, exported.length)
})
