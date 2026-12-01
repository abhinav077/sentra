import { and, eq } from "drizzle-orm"

import { db } from "@/lib/db"
import { workflows } from "@/lib/db/schema"
import { decryptSecret, encryptSecret } from "@/lib/secrets"
import {
  isNotifyOn,
  isSlackWebhookUrl,
  maskSlackWebhook,
  parseRecipients,
  type NotificationSettings,
  type NotificationSettingsView,
} from "./lib/notifications"

// Reads and saves a workflow's notification settings. The Slack webhook URL
// is a credential: it is encrypted before it is stored and never leaves the
// server again, only a hint of it does.
//
// Plain functions that take the org. Imported by the run task: keep it free
// of next/* and React imports.

const DEFAULTS: NotificationSettings = { on: "never" }

// The saved Slack URL, or undefined when there is none or it can't be read
// (for example after ENCRYPTION_KEY changed).
function readSlackWebhook(settings: NotificationSettings) {
  if (!settings.slackWebhook) return undefined
  try {
    return decryptSecret(settings.slackWebhook)
  } catch {
    return undefined
  }
}

function toView(settings: NotificationSettings): NotificationSettingsView {
  const slack = readSlackWebhook(settings)
  return {
    on: settings.on,
    email: settings.email ?? "",
    slackWebhookHint: slack ? maskSlackWebhook(slack) : null,
    emailReady: !!process.env.RESEND_API_KEY,
  }
}

async function load(orgId: string, workflowId: string) {
  const [workflow] = await db
    .select({ notifications: workflows.notifications })
    .from(workflows)
    .where(and(eq(workflows.orgId, orgId), eq(workflows.id, workflowId)))
  return workflow
}

export async function getNotificationSettings(
  orgId: string,
  workflowId: string
): Promise<NotificationSettingsView | undefined> {
  const workflow = await load(orgId, workflowId)
  return workflow ? toView(workflow.notifications ?? DEFAULTS) : undefined
}

export type NotificationSettingsInput = {
  on: string
  email: string
  // A new URL replaces the saved one, null removes it, undefined keeps it.
  slackWebhook?: string | null
}

export type SaveNotificationsResult =
  | { ok: true; settings: NotificationSettingsView }
  // `message` is shown to the user as is.
  | { ok: false; message: string }

export async function saveNotificationSettings(
  orgId: string,
  workflowId: string,
  input: NotificationSettingsInput
): Promise<SaveNotificationsResult> {
  const workflow = await load(orgId, workflowId)
  if (!workflow) return { ok: false, message: "Workflow not found." }
  const current = workflow.notifications ?? DEFAULTS

  if (!isNotifyOn(input.on)) {
    return { ok: false, message: "Choose when to be notified." }
  }
  const recipients = parseRecipients(input.email)
  if (!recipients.ok) return { ok: false, message: recipients.message }

  let slackWebhook = current.slackWebhook
  if (input.slackWebhook === null) {
    slackWebhook = undefined
  } else if (typeof input.slackWebhook === "string") {
    const url = input.slackWebhook.trim()
    if (!isSlackWebhookUrl(url)) {
      return {
        ok: false,
        message:
          "That isn't a Slack webhook URL. It starts with https://hooks.slack.com/",
      }
    }
    slackWebhook = encryptSecret(url)
  }

  if (input.on !== "never" && recipients.emails.length === 0 && !slackWebhook) {
    return {
      ok: false,
      message: "Add an email address or a Slack webhook to send them to.",
    }
  }

  const settings: NotificationSettings = {
    on: input.on,
    ...(recipients.emails.length > 0
      ? { email: recipients.emails.join(", ") }
      : {}),
    ...(slackWebhook ? { slackWebhook } : {}),
  }
  await db
    .update(workflows)
    .set({ notifications: settings })
    .where(and(eq(workflows.orgId, orgId), eq(workflows.id, workflowId)))

  return { ok: true, settings: toView(settings) }
}

// What the run task needs to report a finished run: the workflow's name, its
// steps' titles and where to send the report (the Slack URL decrypted).
export async function getRunNotification(workflowId: string) {
  const [workflow] = await db
    .select({
      name: workflows.name,
      graph: workflows.graph,
      notifications: workflows.notifications,
    })
    .from(workflows)
    .where(eq(workflows.id, workflowId))
  if (!workflow) return undefined

  const settings = workflow.notifications ?? DEFAULTS
  return {
    name: workflow.name,
    graph: workflow.graph,
    on: settings.on,
    emails: parseRecipients(settings.email),
    slackWebhook: readSlackWebhook(settings),
  }
}
