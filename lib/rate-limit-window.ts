// The parts of rate limiting that need no database: what a counter row means
// and how a refusal is worded. Kept apart from lib/rate-limit.ts so unit
// tests can load it.

export type RateLimitRule = { limit: number; windowSeconds: number }

export type RateLimitResult =
  { ok: true } | { ok: false; retryAfterSeconds: number }

// Keys longer than this are cut (a subject can come from a request header).
const MAX_KEY_LENGTH = 200

// The counter row a request is counted in: one per limit and caller.
export function rateLimitKey(name: string, subject: string) {
  return `${name}:${subject}`.slice(0, MAX_KEY_LENGTH)
}

// Reads a counter row after this request was added to it: `count` requests
// so far in the current window, which ends in `secondsLeft`.
export function windowResult(
  rule: RateLimitRule,
  count: number,
  secondsLeft: number
): RateLimitResult {
  if (count <= rule.limit) return { ok: true }
  // Always at least a second, and never longer than a whole window.
  const wait = Math.ceil(Number.isFinite(secondsLeft) ? secondsLeft : 0)
  return {
    ok: false,
    retryAfterSeconds: Math.min(Math.max(wait, 1), rule.windowSeconds),
  }
}

function waitText(seconds: number) {
  if (seconds < 90) return seconds === 1 ? "1 second" : `${seconds} seconds`
  const minutes = Math.ceil(seconds / 60)
  return `${minutes} minutes`
}

export function rateLimitMessage(result: { retryAfterSeconds: number }) {
  return `Too many requests. Try again in ${waitText(result.retryAfterSeconds)}.`
}
