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
