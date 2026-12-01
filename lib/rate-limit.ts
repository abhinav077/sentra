// Request limits per caller, counted in Postgres (the rate_limits table).

import { sql } from "drizzle-orm"

import { db } from "@/lib/db"
import { rateLimits } from "@/lib/db/schema"
import {
  rateLimitKey,
  windowResult,
  type RateLimitResult,
  type RateLimitRule,
} from "./rate-limit-window"

export { rateLimitMessage } from "./rate-limit-window"
export type { RateLimitResult, RateLimitRule } from "./rate-limit-window"

// Every limit is set here. A window is fixed: it opens with a caller's first
// request, and the count starts again once it has passed.
export const RATE_LIMITS = {
  // AI builder, AI edit and Fix with AI, per org. One request can become
  // several calls to the AI provider (repairs and retries), so keep it low.
  ai: { limit: 10, windowSeconds: 60 },
  // Runs started from the editor, per org. The plan's daily quota is checked
  // separately; this stops a burst.
  run: { limit: 20, windowSeconds: 60 },
  // New workflows, per org.
  create: { limit: 20, windowSeconds: 60 },
  // Calls to one workflow's webhook URL.
  webhook: { limit: 30, windowSeconds: 60 },
  // Public share pages, per visitor IP.
  share: { limit: 120, windowSeconds: 60 },
} satisfies Record<string, RateLimitRule>

export type RateLimitName = keyof typeof RATE_LIMITS

// The database's clock, as stored in window_start (a timestamp in UTC). Using
// it for every comparison keeps servers with different clocks in agreement.
const now = sql`(now() at time zone 'utc')`

// Counts one request against `rule` in the counter row `key`.
export async function countRequest(
  key: string,
  rule: RateLimitRule
): Promise<RateLimitResult> {
  const window = sql`make_interval(secs => ${rule.windowSeconds}::int)`
  // On the right-hand side of SET these are the row as it was before.
  const expired = sql`${rateLimits.windowStart} <= ${now} - ${window}`

  // One statement, so two requests at the same moment can't both read the
  // old count: the row is locked while it is updated.
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart: now, count: 1 })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${expired} then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${expired} then ${now} else ${rateLimits.windowStart} end`,
      },
    })
    .returning({
      count: rateLimits.count,
      secondsLeft: sql<number>`extract(epoch from ${rateLimits.windowStart} + ${window} - ${now})::float8`,
    })

  return windowResult(rule, row.count, Number(row.secondsLeft))
}

// Removes counters nobody has used for a day. Returns how many.
export async function sweepRateLimits() {
  const removed = await db
    .delete(rateLimits)
    .where(sql`${rateLimits.windowStart} < ${now} - interval '1 day'`)
    .returning({ key: rateLimits.key })
  return removed.length
}

// One request in about this many also sweeps, so the table stays small
// without a scheduled job.
const SWEEP_EVERY = 200

// Counts one request by `subject` (an org ID, a token, an IP) against the
// named limit.
export async function rateLimit(
  name: RateLimitName,
  subject: string
): Promise<RateLimitResult> {
  try {
    const result = await countRequest(
      rateLimitKey(name, subject),
      RATE_LIMITS[name]
    )
    if (Math.random() < 1 / SWEEP_EVERY) {
      void sweepRateLimits().catch(() => undefined)
    }
    return result
  } catch (error) {
    // A limiter that is down must not take the app down with it.
    console.error(`Rate limit "${name}" could not be checked`, error)
    return { ok: true }
  }
}
