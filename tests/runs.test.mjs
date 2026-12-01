import assert from "node:assert/strict"
import test from "node:test"

import { estimateCostUsd } from "../features/workflows/lib/costs.ts"
import { markStopped } from "../features/workflows/lib/execution.ts"

test("markStopped marks unfinished steps as stopped and keeps the rest", () => {
  const state = markStopped({
    order: ["a", "b", "c", "d"],
    steps: {
      a: { status: "success", durationMs: 5 },
      b: { status: "running" },
      c: { status: "pending" },
      d: { status: "failed", error: "boom" },
    },
  })

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(state.steps).map(([id, step]) => [id, step.status])
    ),
    { a: "success", b: "stopped", c: "stopped", d: "failed" }
  )
  assert.equal(state.steps.a.durationMs, 5)
})

test("estimateCostUsd charges browser time only on Browserbase", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 0 }
  const local = estimateCostUsd({
    model: "google/gemini-3-flash-preview",
    usage,
    browserSeconds: 3600,
    provider: "local",
  })
  const cloud = estimateCostUsd({
    model: "google/gemini-3-flash-preview",
    usage,
    browserSeconds: 3600,
    provider: "browserbase",
  })

  assert.equal(local, 0.5)
  assert.ok(cloud > local)
})

test("numberedItems splits AI-style numbered answers into items", async () => {
  const { numberedItems } =
    await import("../features/workflows/lib/format-output.ts")
  assert.deepEqual(
    numberedItems(
      "1. It's Only the Himalayas - £45.17, 2. Full Moon - £49.43, 3. See America - £48.87"
    ),
    [
      "It's Only the Himalayas - £45.17",
      "Full Moon - £49.43",
      "See America - £48.87",
    ]
  )
  assert.deepEqual(numberedItems("1. First\n2. Second"), ["First", "Second"])
  assert.equal(numberedItems("Example Domain"), undefined)
  assert.equal(numberedItems("1. Only one item"), undefined)
})
