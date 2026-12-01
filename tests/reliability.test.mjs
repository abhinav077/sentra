import assert from "node:assert/strict"
import test from "node:test"

import {
  classifyError,
  MAX_WAIT_SECONDS,
  maxAttempts,
  retryDelayMs,
  runWithRetries,
  StepInputError,
  StepTimeoutError,
  stepTimeoutMs,
  withTimeout,
} from "../src/trigger/retry.ts"
import { stepCacheKey } from "../src/trigger/step-cache.ts"

const noSleep = async () => {}

test("stepCacheKey depends on the instruction and the page, not the query", () => {
  const key = stepCacheKey(
    "Click Travel",
    "https://shop.test/books?session=1#top"
  )
  assert.equal(
    key,
    stepCacheKey(" Click Travel ", "https://shop.test/books?session=2")
  )
  assert.notEqual(key, stepCacheKey("Click Music", "https://shop.test/books"))
  assert.notEqual(key, stepCacheKey("Click Travel", "https://shop.test/cart"))
  assert.match(stepCacheKey("Click Travel", "about:blank"), /^[0-9a-f]{32}$/)
})

test("classifyError sorts errors into kinds", () => {
  assert.equal(classifyError(new StepInputError("URL is required")), "input")
  assert.equal(classifyError(new StepTimeoutError("slow")), "timeout")
  assert.equal(classifyError(new Error("429 Too Many Requests")), "rate-limit")
  assert.equal(
    classifyError(new Error("You exceeded your current quota")),
    "rate-limit"
  )
  assert.equal(
    classifyError(
      new Error("This model is currently experiencing high demand")
    ),
    "overloaded"
  )
  assert.equal(classifyError(new Error("Navigation timed out")), "timeout")
  assert.equal(classifyError(new Error("Element not found")), "transient")
  assert.equal(classifyError("plain string"), "transient")
})

test("retryDelayMs backs off, and waits as long as a rate limit asks", () => {
  assert.equal(retryDelayMs(1, "transient"), 1000)
  assert.equal(retryDelayMs(2, "transient"), 2000)
  assert.equal(retryDelayMs(9, "timeout"), 8000)
  assert.equal(retryDelayMs(1, "overloaded"), 5000)
  assert.equal(retryDelayMs(2, "overloaded"), 10_000)
  assert.equal(retryDelayMs(1, "rate-limit"), 15_000)
  assert.equal(retryDelayMs(2, "rate-limit"), 30_000)
  assert.equal(retryDelayMs(1, "rate-limit", "Please retry in 12.5s."), 13_500)
  assert.equal(retryDelayMs(1, "rate-limit", '"retryDelay": "7s"'), 8000)
  assert.equal(retryDelayMs(1, "rate-limit", "retry in 900s"), 60_000)
})

test("maxAttempts retries page steps but never Start", () => {
  assert.equal(maxAttempts("act"), 3)
  assert.equal(maxAttempts("agent"), 2)
  assert.equal(maxAttempts("transform"), 3)
  assert.equal(maxAttempts("start"), 1)
})

test("withTimeout rejects slow work and passes fast work through", async () => {
  assert.equal(await withTimeout(Promise.resolve("ok"), 50, "Step"), "ok")
  await assert.rejects(
    withTimeout(
      new Promise((resolve) => setTimeout(resolve, 200)),
      20,
      "Open page"
    ),
    (error) =>
      error instanceof StepTimeoutError &&
      /Open page timed out/.test(error.message)
  )
})

test("runWithRetries retries until an attempt succeeds", async () => {
  const seen = []
  const result = await runWithRetries({
    attempts: 3,
    timeoutMs: 1000,
    label: "Act",
    sleep: noSleep,
    attempt: async (number) => {
      if (number < 3) throw new Error(`boom ${number}`)
      return `done on ${number}`
    },
    beforeRetry: async ({ failed, kind, failure }) => {
      seen.push([failed, kind, failure.error])
    },
  })
  assert.equal(result, "done on 3")
  assert.deepEqual(seen, [
    [1, "transient", "boom 1"],
    [2, "transient", "boom 2"],
  ])
})

test("runWithRetries gives up after the last attempt with its error", async () => {
  let calls = 0
  await assert.rejects(
    runWithRetries({
      attempts: 2,
      timeoutMs: 1000,
      label: "Act",
      sleep: noSleep,
      attempt: async () => {
        calls++
        throw new Error(`boom ${calls}`)
      },
      beforeRetry: async () => {},
    }),
    /boom 2/
  )
  assert.equal(calls, 2)
})

test("runWithRetries never retries a problem with the step's settings", async () => {
  let calls = 0
  let retried = false
  await assert.rejects(
    runWithRetries({
      attempts: 3,
      timeoutMs: 1000,
      label: "Open URL",
      sleep: noSleep,
      attempt: async () => {
        calls++
        throw new StepInputError("URL is required")
      },
      beforeRetry: async () => {
        retried = true
      },
    }),
    /URL is required/
  )
  assert.equal(calls, 1)
  assert.equal(retried, false)
})

test("runWithRetries waits for the delay the error kind calls for", async () => {
  const waits = []
  await runWithRetries({
    attempts: 2,
    timeoutMs: 1000,
    label: "Extract",
    sleep: async (ms) => void waits.push(ms),
    attempt: async (number) => {
      if (number === 1) throw new Error("429: quota exceeded, retry in 4s")
      return "ok"
    },
    beforeRetry: async () => {},
  })
  assert.deepEqual(waits, [5000])
})

test("every step type in the registry has an executor", async () => {
  const { readFile } = await import("node:fs/promises")
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8")
  const registry = await read("../features/workflows/nodes/nodes-registery.ts")
  // The executors are spread over two files.
  const executors =
    (await read("../src/trigger/executors.ts")) +
    (await read("../src/trigger/step-executors.ts"))

  const types = [...registry.matchAll(/^    type: "([a-z-]+)",$/gm)].map(
    (match) => match[1]
  )
  assert.ok(types.includes("transform"))
  assert.ok(types.includes("google-sheets"))
  assert.match(executors, /^ {2}\.\.\.stepExecutors,$/m)
  for (const type of types) {
    // A Loop has no executor: the walk repeats its steps (src/trigger/walk.ts).
    if (type === "loop") continue
    assert.match(executors, new RegExp(`^  "?${type}"?: async`, "m"), type)
  }
})

test("the new steps have their own attempts and time limits", () => {
  // A Wait may take its full five minutes; a condition is instant.
  assert.equal(stepTimeoutMs("wait"), (MAX_WAIT_SECONDS + 10) * 1000)
  assert.equal(stepTimeoutMs("condition"), 5000)
  assert.equal(stepTimeoutMs("http-request"), 30_000)
  assert.equal(maxAttempts("http-request"), 3)
  assert.equal(maxAttempts("slack"), 2)
  assert.equal(maxAttempts("google-sheets"), 2)
  // Trying a pause or a comparison again changes nothing.
  assert.equal(maxAttempts("wait"), 1)
  assert.equal(maxAttempts("condition"), 1)
})
