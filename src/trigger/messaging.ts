// The Send to Slack and Send to Discord steps: a message posted to an
// incoming webhook. No Trigger.dev imports, so the unit tests can load this
// file; `fetch` can be swapped for theirs.

import { StepInputError } from "./retry.ts"

type Fetch = typeof fetch

function parseWebhookUrl(raw: string, service: string) {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new StepInputError(`The ${service} webhook URL is not a valid URL`)
  }
  if (url.protocol !== "https:") {
    throw new StepInputError(
      `The ${service} webhook URL must start with https://`
    )
  }
  return url
}

// A Slack incoming webhook: https://hooks.slack.com/services/… (or
// /triggers/… for a workflow webhook).
export function checkSlackWebhookUrl(raw: string) {
  const url = parseWebhookUrl(raw, "Slack")
  if (url.hostname !== "hooks.slack.com") {
    throw new StepInputError(
      "That isn't a Slack webhook URL. It should start with https://hooks.slack.com/"
    )
  }
  return url
}

const DISCORD_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "ptb.discord.com",
  "canary.discord.com",
])

// A Discord webhook: https://discord.com/api/webhooks/<id>/<token>.
export function checkDiscordWebhookUrl(raw: string) {
  const url = parseWebhookUrl(raw, "Discord")
  if (
    !DISCORD_HOSTS.has(url.hostname) ||
    !/^\/api(\/v\d+)?\/webhooks\/[^/]+\/[^/]+/.test(url.pathname)
  ) {
    throw new StepInputError(
      "That isn't a Discord webhook URL. It should start with https://discord.com/api/webhooks/"
    )
  }
  return url
}

// Cuts a long message into parts of at most `max` characters, at line breaks
// where it can. What doesn't fit in `maxParts` parts is dropped, with a note
// at the end of the last one.
export function splitMessage(text: string, max: number, maxParts: number) {
  const parts: string[] = []
  let rest = text.trim()
  while (rest.length > max && parts.length < maxParts - 1) {
    const window = rest.slice(0, max)
    // A line break is the best place to cut, then a space.
    const line = window.lastIndexOf("\n")
    const space = window.lastIndexOf(" ")
    const end = line > max / 2 ? line : space > max / 2 ? space : max
    parts.push(rest.slice(0, end).trimEnd())
    rest = rest.slice(end).trimStart()
  }
  if (rest.length > max) {
    const note = "\n… (shortened)"
    rest = rest.slice(0, max - note.length).trimEnd() + note
  }
  if (rest) parts.push(rest)
  return parts
}

async function post(
  fetcher: Fetch,
  url: URL,
  payload: unknown,
  timeoutMs: number,
  service: string
) {
  try {
    return await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    throw new Error(
      timedOut
        ? `${service} did not answer within ${Math.round(timeoutMs / 1000)}s (timed out)`
        : `Could not reach ${service}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

// A refusal is final (the URL or the message is wrong); a busy service or a
// rate limit is worth another try.
function refused(service: string, status: number, reason: string) {
  const message = `${service} refused the message (${status}): ${reason || "no reason given"}`
  return status === 429 || status >= 500
    ? new Error(message)
    : new StepInputError(message)
}

const SLACK_MAX_CHARS = 40_000

export async function sendSlackMessage({
  webhookUrl,
  message,
  timeoutMs,
  fetch: fetcher = fetch,
}: {
  webhookUrl: string
  message: string
  timeoutMs: number
  fetch?: Fetch
}) {
  const url = checkSlackWebhookUrl(webhookUrl)
  const [text] = splitMessage(message, SLACK_MAX_CHARS, 1)
  if (!text) throw new StepInputError("Message is required")

  const response = await post(fetcher, url, { text }, timeoutMs, "Slack")
  // Slack answers "ok", or a short code such as "no_service".
  const answer = (await response.text().catch(() => "")).trim()
  if (!response.ok) {
    const hint =
      response.status === 404 || response.status === 403
        ? ". Check that the webhook URL is complete and still active"
        : ""
    throw refused("Slack", response.status, answer.slice(0, 200) + hint)
  }
  return { ok: true }
}

const DISCORD_MAX_CHARS = 2000
const DISCORD_MAX_PARTS = 5

export async function sendDiscordMessage({
  webhookUrl,
  message,
  timeoutMs,
  fetch: fetcher = fetch,
}: {
  webhookUrl: string
  message: string
  timeoutMs: number
  fetch?: Fetch
}) {
  const url = checkDiscordWebhookUrl(webhookUrl)
  // Discord takes 2,000 characters per message, so a long one goes out in
  // parts.
  const parts = splitMessage(message, DISCORD_MAX_CHARS, DISCORD_MAX_PARTS)
  if (parts.length === 0) throw new StepInputError("Message is required")
  // Makes Discord answer with the message (or the error) instead of nothing.
  url.searchParams.set("wait", "true")

  for (const [index, content] of parts.entries()) {
    try {
      const response = await post(
        fetcher,
        url,
        // Text read from a web page must not be able to ping @everyone.
        { content, allowed_mentions: { parse: [] } },
        timeoutMs,
        "Discord"
      )
      if (!response.ok) {
        const text = await response.text().catch(() => "")
        let reason = text.slice(0, 200)
        try {
          const json = JSON.parse(text) as {
            message?: string
            retry_after?: number
          }
          if (json.message) reason = json.message
          if (json.retry_after) reason += ` Retry after ${json.retry_after}s`
        } catch {
          // Not JSON: keep the text.
        }
        throw refused("Discord", response.status, reason)
      }
    } catch (error) {
      // Trying again would post the parts that already went out twice.
      if (index > 0 && error instanceof Error) {
        throw new StepInputError(
          `${error.message} (${index} of ${parts.length} parts of the message were sent)`
        )
      }
      throw error
    }
  }
  return { ok: true }
}
