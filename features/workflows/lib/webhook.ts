// A workflow's webhook: the URL another app calls to start a run. Shared by
// the editor and the /api/hooks route.

import type { RunInput } from "./run-inputs.ts"

// The largest request body the webhook reads. Ten inputs of 2,000 characters
// fit several times over.
export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024

export function webhookPath(token: string) {
  return `/api/hooks/${token}`
}

// Tokens come from randomToken() in lib/secrets.ts: base64url text.
export function looksLikeWebhookToken(token: string) {
  return /^[A-Za-z0-9_-]{16,128}$/.test(token)
}

export type WebhookBody =
  { ok: true; values: Record<string, unknown> } | { ok: false; message: string }

// Reads a webhook call's body: nothing at all, or a JSON object whose keys
// are input names.
export function parseWebhookBody(text: string): WebhookBody {
  if (!text.trim()) return { ok: true, values: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, message: "The request body isn't valid JSON." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      message:
        'Send a JSON object whose keys are the workflow\'s input names, for example {"search_term": "shoes"}.',
    }
  }
  return { ok: true, values: parsed as Record<string, unknown> }
}

// Wraps text in single quotes for a shell.
function shellQuote(text: string) {
  return `'${text.replace(/'/g, `'\\''`)}'`
}

// A ready-to-paste command that calls the webhook with the workflow's inputs
// (each one's default, or a placeholder to replace).
export function webhookCurl(url: string, inputs: RunInput[]) {
  const lines = [`curl -X POST ${shellQuote(url)}`]
  if (inputs.length > 0) {
    const body = Object.fromEntries(
      inputs.map((input) => [input.name, input.defaultValue || "..."])
    )
    lines.push(
      `-H 'Content-Type: application/json'`,
      `-d ${shellQuote(JSON.stringify(body))}`
    )
  }
  return lines.join(" \\\n  ")
}
