"use server"

import { auth } from "@clerk/nextjs/server"

import {
  getTriggerSettings,
  turnOffWebhook,
  turnOnWebhook,
  type TriggerSettings,
} from "./triggers"

// Server actions for a workflow's schedule and webhook. Each one checks the
// signed-in org, and the functions they call only touch a workflow that
// belongs to it.

async function requireOrg() {
  const { orgId } = await auth()

  if (!orgId) {
    throw new Error("No active organization")
  }

  return orgId
}

function found(settings: TriggerSettings | undefined) {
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
