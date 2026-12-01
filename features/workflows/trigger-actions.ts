"use server"

import { auth } from "@clerk/nextjs/server"

import {
  getNotificationSettings,
  saveNotificationSettings,
  type SaveNotificationsResult,
} from "./notification-store"
import {
  getTriggerSettings,
  saveSchedule,
  turnOffWebhook,
  turnOnWebhook,
  type SaveScheduleResult,
} from "./triggers"

// Server actions for a workflow's schedule, webhook and notifications. Each
// one checks the signed-in org, and the functions they call only touch a
// workflow that belongs to it.

async function requireOrg() {
  const { orgId } = await auth()

  if (!orgId) {
    throw new Error("No active organization")
  }

  return orgId
}

function found<Settings>(settings: Settings | undefined) {
  if (!settings) throw new Error("Workflow not found")
  return settings
}

export async function getTriggerSettingsAction(workflowId: string) {
  const orgId = await requireOrg()
  return found(await getTriggerSettings(orgId, workflowId))
}

// Switches the webhook on (keeping its URL if it is already on), or gives it
// a new URL when `regenerate` is set.
export async function turnOnWebhookAction(
  workflowId: string,
  regenerate = false
) {
  const orgId = await requireOrg()
  return found(
    await turnOnWebhook(orgId, workflowId, { regenerate: regenerate === true })
  )
}

export async function turnOffWebhookAction(workflowId: string) {
  const orgId = await requireOrg()
  return found(await turnOffWebhook(orgId, workflowId))
}

export async function saveScheduleAction(
  workflowId: string,
  schedule: { enabled: boolean; cron: string; timezone: string }
): Promise<SaveScheduleResult> {
  const orgId = await requireOrg()
  return saveSchedule(orgId, workflowId, {
    enabled: schedule.enabled === true,
    cron: String(schedule.cron ?? ""),
    timezone: String(schedule.timezone ?? ""),
  })
}

// The notification settings as the browser may see them: the Slack webhook
// URL itself is never sent, only a hint that one is saved.
export async function getNotificationSettingsAction(workflowId: string) {
  const orgId = await requireOrg()
  return found(await getNotificationSettings(orgId, workflowId))
}

export async function saveNotificationSettingsAction(
  workflowId: string,
  settings: {
    on: string
    email: string
    // A new URL replaces the saved one, null removes it, undefined keeps it.
    slackWebhook?: string | null
  }
): Promise<SaveNotificationsResult> {
  const orgId = await requireOrg()
  return saveNotificationSettings(orgId, workflowId, {
    on: String(settings.on ?? ""),
    email: String(settings.email ?? ""),
    slackWebhook:
      settings.slackWebhook === null || settings.slackWebhook === undefined
        ? settings.slackWebhook
        : String(settings.slackWebhook),
  })
}
