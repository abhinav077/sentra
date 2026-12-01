import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import {
  rateLimitKey,
  rateLimitMessage,
  windowResult,
} from "../lib/rate-limit-window.ts"

const rule = { limit: 3, windowSeconds: 60 }

test("requests up to the limit pass, the next one is refused", () => {
  assert.deepEqual(windowResult(rule, 1, 60), { ok: true })
  assert.deepEqual(windowResult(rule, 3, 12), { ok: true })
  assert.deepEqual(windowResult(rule, 4, 12), {
    ok: false,
    retryAfterSeconds: 12,
  })
})

test("the wait is rounded up and stays between a second and one window", () => {
  assert.equal(windowResult(rule, 9, 12.2).retryAfterSeconds, 13)
  assert.equal(windowResult(rule, 9, 0.01).retryAfterSeconds, 1)
  // The window ended between the count and the reply.
  assert.equal(windowResult(rule, 9, -3).retryAfterSeconds, 1)
  assert.equal(windowResult(rule, 9, 500).retryAfterSeconds, 60)
  assert.equal(windowResult(rule, 9, Number.NaN).retryAfterSeconds, 1)
})

test("a counter is kept per limit and caller, with a bounded key", () => {
  assert.equal(rateLimitKey("run", "org_1"), "run:org_1")
  assert.notEqual(rateLimitKey("run", "org_1"), rateLimitKey("ai", "org_1"))
  assert.equal(rateLimitKey("share", "x".repeat(5000)).length, 200)
})

test("the refusal says how long to wait", () => {
  assert.equal(
    rateLimitMessage({ retryAfterSeconds: 1 }),
    "Too many requests. Try again in 1 second."
  )
  assert.equal(
    rateLimitMessage({ retryAfterSeconds: 45 }),
    "Too many requests. Try again in 45 seconds."
  )
  assert.equal(
    rateLimitMessage({ retryAfterSeconds: 600 }),
    "Too many requests. Try again in 10 minutes."
  )
})

test("the limiter counts in one atomic statement and fails open", async () => {
  const source = await readFile(
    new URL("../lib/rate-limit.ts", import.meta.url),
    "utf8"
  )

  assert.match(
    source,
    /\.insert\(rateLimits\)[\s\S]*?\.onConflictDoUpdate\([\s\S]*?\.returning\(/
  )
  assert.match(source, /catch \(error\) \{[\s\S]*?return \{ ok: true \}/)
  for (const name of ["ai", "run", "create", "webhook", "share"]) {
    assert.match(
      source,
      new RegExp(`\\b${name}: \\{ limit: \\d+, windowSeconds`)
    )
  }
})
