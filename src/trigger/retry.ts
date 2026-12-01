// Retry rules for workflow steps. Kept free of SDK imports so the unit tests
// can import it directly.

// A problem with the step's own settings (a missing field, a bad URL, a
// missing API key). Trying again can't fix it, so the step fails at once.
export class StepInputError extends Error {
  name = "StepInputError"
}

export class StepTimeoutError extends Error {
  name = "StepTimeoutError"
}

// "overloaded" is the AI provider being busy (a 503), "rate-limit" is our own
// quota (a 429). Neither is the page's fault.
export type ErrorKind =
  "input" | "rate-limit" | "overloaded" | "timeout" | "transient"

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function classifyError(error: unknown): ErrorKind {
  if (error instanceof StepInputError) return "input"
  if (error instanceof StepTimeoutError) return "timeout"
  const message = messageOf(error)
  if (
    /\b429\b|quota|rate.?limit|resource.?exhausted|too many requests/i.test(
      message
    )
  ) {
    return "rate-limit"
  }
  if (/\b503\b|high demand|overloaded|unavailable/i.test(message)) {
    return "overloaded"
  }
  if (/timed? ?out|timeout/i.test(message)) return "timeout"
  return "transient"
}

// How many times each step type may run. Agent steps make many AI calls, so
// they get one retry; Start never fails.
const MAX_ATTEMPTS: Record<string, number> = {
  "open-url": 3,
  login: 2,
  act: 3,
  extract: 3,
  observe: 3,
  agent: 2,
  transform: 3,
  "send-email": 2,
  // Only a GET is tried again (see the executor); a POST might run twice.
  "http-request": 3,
  screenshot: 2,
  slack: 2,
  discord: 2,
  "google-sheets": 2,
}

export function maxAttempts(type: string) {
  return MAX_ATTEMPTS[type] ?? 1
}

// The longest a Wait step may pause.
export const MAX_WAIT_SECONDS = 300

// The longest one attempt of each step type may take.
const STEP_TIMEOUT_MS: Record<string, number> = {
  "open-url": 30_000,
  login: 90_000,
  act: 60_000,
  extract: 90_000,
  observe: 60_000,
  agent: 300_000,
  transform: 60_000,
  "send-email": 20_000,
  "http-request": 30_000,
  condition: 5000,
  wait: (MAX_WAIT_SECONDS + 10) * 1000,
  screenshot: 45_000,
  slack: 20_000,
  // A long message goes out in up to five parts.
  discord: 40_000,
  "google-sheets": 45_000,
}

export function stepTimeoutMs(type: string) {
  return STEP_TIMEOUT_MS[type] ?? 60_000
}

const MAX_RATE_LIMIT_WAIT_MS = 60_000

// How long to wait before the next attempt. `attempt` is the one that just
// failed (1 = the first). Rate limits wait for as long as the provider asks
// ("retry in 12.5s", "retryDelay": "12s"), or 15s, 30s… when it doesn't say.
export function retryDelayMs(attempt: number, kind: ErrorKind, message = "") {
  if (kind === "rate-limit") {
    const asked = /retry(?:Delay"?:\s*"?| in | after )\s*([\d.]+)\s*s/i.exec(
      message
    )
    const ms = asked
      ? Math.ceil(Number(asked[1]) * 1000) + 1000
      : 15_000 * attempt
    return Math.min(ms, MAX_RATE_LIMIT_WAIT_MS)
  }
  if (kind === "overloaded") return Math.min(5000 * 2 ** (attempt - 1), 20_000)
  return Math.min(1000 * 2 ** (attempt - 1), 8000)
}

// Rejects when `work` takes longer than `ms`. The work itself isn't
// cancelled, so pass the same limit to the underlying call where it has one.
export async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new StepTimeoutError(
                `${label} timed out after ${Math.round(ms / 1000)}s`
              )
            ),
          ms
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export type AttemptFailure = { error: string; durationMs: number }

// Runs `attempt` until it succeeds, the error can't be fixed by retrying, or
// the attempts run out. `beforeRetry` runs after each failed attempt that will
// be retried: the caller records the failure and repairs the page there.
export async function runWithRetries<T>(options: {
  attempts: number
  timeoutMs: number
  label: string
  attempt: (number: number) => Promise<T>
  beforeRetry: (info: {
    failed: number
    kind: ErrorKind
    failure: AttemptFailure
    delayMs: number
  }) => Promise<void>
  sleep?: (ms: number) => Promise<void>
}): Promise<T> {
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  for (let number = 1; ; number++) {
    const startedAt = Date.now()
    try {
      return await withTimeout(
        options.attempt(number),
        options.timeoutMs,
        options.label
      )
    } catch (error) {
      const kind = classifyError(error)
      if (kind === "input" || number >= options.attempts) throw error
      const message = messageOf(error)
      const delayMs = retryDelayMs(number, kind, message)
      await options.beforeRetry({
        failed: number,
        kind,
        failure: { error: message, durationMs: Date.now() - startedAt },
        delayMs,
      })
      await sleep(delayMs)
    }
  }
}
