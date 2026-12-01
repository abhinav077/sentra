import { and, eq } from "drizzle-orm"

import { db } from "@/lib/db"
import { workflows, type Workflow } from "@/lib/db/schema"
import { randomToken } from "@/lib/secrets"

// How a workflow is started besides the Run button: its schedule and its
// webhook. These settings live on the workflow row, not in the canvas.
//
// Plain functions that take the org, so the server actions, the webhook
// route and the scheduled task can share them. Imported by Trigger.dev tasks:
// keep it free of next/* and React imports.

export type TriggerSettings = Pick<
  Workflow,
  "scheduleEnabled" | "scheduleCron" | "scheduleTimezone" | "webhookToken"
>

const settingsColumns = {
  scheduleEnabled: workflows.scheduleEnabled,
  scheduleCron: workflows.scheduleCron,
  scheduleTimezone: workflows.scheduleTimezone,
  webhookToken: workflows.webhookToken,
}

const ownedBy = (orgId: string, workflowId: string) =>
  and(eq(workflows.orgId, orgId), eq(workflows.id, workflowId))

export async function getTriggerSettings(
  orgId: string,
  workflowId: string
): Promise<TriggerSettings | undefined> {
  const [settings] = await db
    .select(settingsColumns)
    .from(workflows)
    .where(ownedBy(orgId, workflowId))
  return settings
}

// --- Webhook ---------------------------------------------------------------

// Switches the webhook on and returns its settings. An existing token is
// kept unless `regenerate` is set, which makes the old URL stop working.
export async function turnOnWebhook(
  orgId: string,
  workflowId: string,
  { regenerate = false } = {}
): Promise<TriggerSettings | undefined> {
  const current = await getTriggerSettings(orgId, workflowId)
  if (!current || (current.webhookToken && !regenerate)) return current

  const [settings] = await db
    .update(workflows)
    .set({ webhookToken: randomToken() })
    .where(ownedBy(orgId, workflowId))
    .returning(settingsColumns)
  return settings
}

// Switches the webhook off. Its URL stops working for good.
export async function turnOffWebhook(
  orgId: string,
  workflowId: string
): Promise<TriggerSettings | undefined> {
  const [settings] = await db
    .update(workflows)
    .set({ webhookToken: null })
    .where(ownedBy(orgId, workflowId))
    .returning(settingsColumns)
  return settings
}

// The workflow a webhook URL belongs to. The token is the only credential.
export async function getWorkflowByWebhookToken(token: string) {
  const [workflow] = await db
    .select()
    .from(workflows)
    .where(eq(workflows.webhookToken, token))
  return workflow
}
