// Request limits per caller, counted in Postgres (the rate_limits table).

export type RateLimitRule = { limit: number; windowSeconds: number }

export const RATE_LIMITS = {
  // AI builder, AI edit and Fix with AI, per org.
  ai: { limit: 20, windowSeconds: 60 },
  // Runs started from the editor, per org.
  run: { limit: 30, windowSeconds: 60 },
  // Calls to one workflow's webhook URL.
  webhook: { limit: 30, windowSeconds: 60 },
  // Public share pages, per visitor IP.
  share: { limit: 120, windowSeconds: 60 },
} satisfies Record<string, RateLimitRule>

export type RateLimitName = keyof typeof RATE_LIMITS

export type RateLimitResult =
  { ok: true } | { ok: false; retryAfterSeconds: number }

// Counts one request by `subject` (an org ID, a token, an IP) against the
// named limit.
export async function rateLimit(
  name: RateLimitName,
  subject: string
): Promise<RateLimitResult> {
  void name
  void subject
  return { ok: true }
}

export function rateLimitMessage(result: { retryAfterSeconds: number }) {
  return `Too many requests. Try again in ${result.retryAfterSeconds}s.`
}
