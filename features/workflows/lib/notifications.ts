// Telling people how a run ended: the settings saved on a workflow, and the
// message that goes out by email and to Slack. Shared by the editor, the
// server and the run task; the only import is another pure file.

import { formatDuration } from "./execution.ts"

// When to send: "failure" = only failed runs, "always" = every finished run.
export type NotifyOn = "never" | "failure" | "always"

// Who to tell when a workflow's run ends. Saved on the workflow row.
export type NotificationSettings = {
  on: NotifyOn
  // Comma-separated email addresses.
  email?: string
  // A Slack incoming-webhook URL, encrypted with lib/secrets.ts.
  slackWebhook?: string
}

// The settings as the browser sees them: the Slack URL is a credential, so
// only whether one is saved and its last few characters are sent.
export type NotificationSettingsView = {
  on: NotifyOn
  email: string
  slackWebhookHint: string | null
  // False when the server has no RESEND_API_KEY, so emails can't go out yet.
  emailReady: boolean
}

export const NOTIFY_ON_LABELS: Record<NotifyOn, string> = {
  never: "Never",
  failure: "Only when a run fails",
  always: "After every run",
}

export const MAX_NOTIFICATION_RECIPIENTS = 10

export function isNotifyOn(value: unknown): value is NotifyOn {
  return value === "never" || value === "failure" || value === "always"
}

export function shouldNotify(on: NotifyOn, status: "completed" | "failed") {
  return on === "always" || (on === "failure" && status === "failed")
}

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/

export type Recipients =
  { ok: true; emails: string[] } | { ok: false; message: string }

// Reads "a@x.com, b@y.com" into a list without repeats. Commas, semicolons
// and new lines all separate addresses.
export function parseRecipients(text: string | undefined): Recipients {
  const emails: string[] = []
  for (const part of (text ?? "").split(/[,;\n]/)) {
    const email = part.trim()
    if (!email) continue
    if (email.length > 254 || !EMAIL.test(email)) {
      return {
        ok: false,
        message: `"${email.slice(0, 60)}" isn't a valid email address.`,
      }
    }
    if (!emails.some((other) => other.toLowerCase() === email.toLowerCase())) {
      emails.push(email)
    }
  }
  if (emails.length > MAX_NOTIFICATION_RECIPIENTS) {
    return {
      ok: false,
      message: `Add at most ${MAX_NOTIFICATION_RECIPIENTS} email addresses.`,
    }
  }
  return { ok: true, emails }
}

// Slack incoming webhooks all live under https://hooks.slack.com/. Anything
// else is refused, so a saved URL can never make the server call another host.
export function isSlackWebhookUrl(text: string) {
  try {
    const url = new URL(text)
    return (
      url.protocol === "https:" &&
      url.hostname === "hooks.slack.com" &&
      !url.username &&
      !url.password &&
      url.port === "" &&
      url.pathname.length > 1 &&
      text.length <= 500
    )
  } catch {
    return false
  }
}

// What the editor shows for a saved webhook: enough to recognise it by.
export function maskSlackWebhook(url: string) {
  return `hooks.slack.com/…${url.slice(-4)}`
}

const TRIGGER_WORDS = {
  manual: "by hand",
  schedule: "by its schedule",
  webhook: "by a webhook call",
} as const

export type RunReport = {
  workflowName: string
  status: "completed" | "failed"
  // The step that failed, by its title on the canvas.
  failedStep?: string
  error?: string
  durationMs: number
  trigger: keyof typeof TRIGGER_WORDS
  // Where to open the workflow.
  url: string
}

const shorten = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

// Slack reads &, < and > as markup.
const slackEscape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

// The email (subject and plain text) and the Slack message for a finished
// run: the workflow, how it ended, what failed, how long it took, what
// started it and a link back.
export function buildRunMessage(report: RunReport) {
  const failed = report.status === "failed"
  const name = shorten(report.workflowName.trim() || "Untitled workflow", 80)
  const error = failed
    ? shorten(report.error?.trim() || "The run failed.", 600)
    : undefined
  const took = formatDuration(Math.max(0, report.durationMs))
  const startedBy = TRIGGER_WORDS[report.trigger] ?? TRIGGER_WORDS.manual

  const subject = failed
    ? `Workflow failed: ${name}`
    : `Workflow finished: ${name}`

  const text = [
    failed
      ? `Your workflow "${name}" failed.`
      : `Your workflow "${name}" finished successfully.`,
    "",
    ...(failed && report.failedStep
      ? [`Failed step: ${report.failedStep}`]
      : []),
    ...(error ? [`Error: ${error}`] : []),
    `Took: ${took}`,
    `Started: ${startedBy}`,
    "",
    `Open the workflow: ${report.url}`,
  ].join("\n")

  const slackText = [
    failed
      ? `:x: *Workflow failed: ${slackEscape(name)}*`
      : `:white_check_mark: *Workflow finished: ${slackEscape(name)}*`,
    ...(failed && report.failedStep
      ? [`*Failed step:* ${slackEscape(report.failedStep)}`]
      : []),
    ...(error ? [`*Error:* ${slackEscape(error)}`] : []),
    `Took ${took} · started ${startedBy}`,
    `<${report.url}|Open the workflow>`,
  ].join("\n")

  return { subject, text, slackText }
}

export type SlackResult = { ok: true } | { ok: false; message: string }

// Posts a message to a Slack incoming webhook. Never throws: a webhook that
// is gone, slow or unreachable comes back as a result. The caller checks the
// URL with isSlackWebhookUrl first.
export async function postToSlack(
  url: string,
  text: string,
  send: typeof fetch = fetch
): Promise<SlackResult> {
  try {
    const response = await send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      // Don't follow a redirect to some other host.
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    })
    if (response.ok) return { ok: true }
    const detail = await response.text().catch(() => "")
    return {
      ok: false,
      message: `Slack answered ${response.status}${detail ? `: ${shorten(detail, 200)}` : ""}`,
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}
