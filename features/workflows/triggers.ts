import { schedules } from "@trigger.dev/sdk"
import { and, count, eq } from "drizzle-orm"

import { getOrgLimits } from "@/features/billing/server"
import { db } from "@/lib/db"
import { workflows, type Workflow } from "@/lib/db/schema"
import { randomToken } from "@/lib/secrets"
import { findRunInputs, resolveRunInputs } from "./lib/run-inputs"
import {
  canonicalTimezone,
  SCHEDULE_TASK_ID,
  validateCron,
} from "./lib/schedule"
import { validateWorkflow } from "./lib/validate"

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

// --- Schedule --------------------------------------------------------------

// The part of the Trigger.dev schedules API used here, so tests can pass a
// stand-in.
export type ScheduleApi = Pick<typeof schedules, "create" | "update" | "del">

// One Trigger.dev schedule per workflow. Creating with the same key again
// updates that schedule instead of adding a second one.
export function scheduleKey(workflowId: string) {
  return `workflow-${workflowId}`
}

const isNotFound = (error: unknown) =>
  (error as { status?: number } | null)?.status === 404

// Why Trigger.dev refused a schedule, in words for the editor.
function scheduleErrorMessage(error: unknown) {
  const text = error instanceof Error ? error.message : String(error)
  if (/not found in project|is not a scheduled task/i.test(text)) {
    return "Schedules aren't ready yet: the background worker hasn't registered the schedule task. Start (or deploy) the Trigger.dev worker and try again."
  }
  if (/timezone/i.test(text)) {
    return "That timezone isn't supported. Pick another one."
  }
  if (/limit/i.test(text)) {
    return "No more schedules can be added right now: the Trigger.dev project has reached its schedule limit."
  }
  return "The schedule couldn't be saved. Try again in a moment."
}

// Removes a workflow's Trigger.dev schedule. One that is already gone is fine.
export async function removeTriggerSchedule(
  scheduleId: string,
  api: ScheduleApi = schedules
) {
  try {
    await api.del(scheduleId)
  } catch (error) {
    if (!isNotFound(error)) throw error
  }
}

export async function countActiveSchedules(orgId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(workflows)
    .where(and(eq(workflows.orgId, orgId), eq(workflows.scheduleEnabled, true)))
  return row?.total ?? 0
}

// Why a workflow can't run on a schedule as it is saved now, if it can't.
export function scheduleProblem(graph: Workflow["graph"]) {
  const issues = graph
    ? validateWorkflow(graph)
    : [{ message: "Add some steps first." }]
  if (issues.length > 0) {
    return `This workflow can't run yet. ${issues[0].message}`
  }
  // A scheduled run has nobody to ask, so every required input needs a
  // default.
  const inputs = resolveRunInputs(findRunInputs(graph!), undefined)
  if (!inputs.ok) {
    const names = Object.keys(inputs.problems)
      .map((name) => `"${name}"`)
      .join(", ")
    return `A scheduled run has nobody to fill in ${names}. Give ${names.includes(",") ? "them" : "it"} a default value, or make ${names.includes(",") ? "them" : "it"} optional.`
  }
  return undefined
}

export type SaveScheduleResult =
  | { ok: true; settings: TriggerSettings }
  // `message` is shown to the user as is.
  | { ok: false; message: string }

// Saves a workflow's schedule and keeps its Trigger.dev schedule in step:
// created or updated while it is on, deleted when it is switched off.
export async function saveSchedule(
  orgId: string,
  workflowId: string,
  schedule: { enabled: boolean; cron: string; timezone: string },
  api: ScheduleApi = schedules
): Promise<SaveScheduleResult> {
  const [workflow] = await db
    .select()
    .from(workflows)
    .where(ownedBy(orgId, workflowId))
  if (!workflow) return { ok: false, message: "Workflow not found." }

  const save = async (values: Partial<typeof workflows.$inferInsert>) => {
    const [settings] = await db
      .update(workflows)
      .set(values)
      .where(ownedBy(orgId, workflowId))
      .returning(settingsColumns)
    return { ok: true as const, settings }
  }

  if (!schedule.enabled) {
    if (workflow.triggerScheduleId) {
      try {
        await removeTriggerSchedule(workflow.triggerScheduleId, api)
      } catch (error) {
        console.error("Could not delete the schedule", error)
        return {
          ok: false,
          message: "The schedule couldn't be switched off. Try again.",
        }
      }
    }
    // The times are kept, so switching it back on starts from them.
    return save({ scheduleEnabled: false, triggerScheduleId: null })
  }

  const cron = schedule.cron.trim().replace(/\s+/g, " ")
  const checked = validateCron(cron)
  if (!checked.ok) return { ok: false, message: checked.message }
  const timezone = canonicalTimezone(schedule.timezone)
  if (!timezone) {
    return { ok: false, message: "Pick a timezone from the list." }
  }

  if (!workflow.scheduleEnabled) {
    const [active, limits] = await Promise.all([
      countActiveSchedules(orgId),
      getOrgLimits(orgId),
    ])
    if (active >= limits.maxActiveSchedules) {
      const allowed = limits.maxActiveSchedules
      return {
        ok: false,
        message: `Your plan allows ${allowed} active ${allowed === 1 ? "schedule" : "schedules"}, and ${allowed === 1 ? "it is" : "they are all"} in use. Switch one off on another workflow, or upgrade your plan.`,
      }
    }
  }

  const problem = scheduleProblem(workflow.graph)
  if (problem) return { ok: false, message: problem }

  let scheduleId: string
  try {
    const options = {
      task: SCHEDULE_TASK_ID,
      cron,
      timezone,
      externalId: workflow.id,
    }
    let saved
    if (workflow.triggerScheduleId) {
      // A schedule deleted behind our back is simply created again.
      saved = await api
        .update(workflow.triggerScheduleId, options)
        .catch((error: unknown) => {
          if (!isNotFound(error)) throw error
          return undefined
        })
    }
    saved ??= await api.create({
      ...options,
      deduplicationKey: scheduleKey(workflow.id),
    })
    scheduleId = saved.id
  } catch (error) {
    console.error("Could not save the schedule", error)
    return { ok: false, message: scheduleErrorMessage(error) }
  }

  return save({
    scheduleCron: cron,
    scheduleTimezone: timezone,
    scheduleEnabled: true,
    triggerScheduleId: scheduleId,
  })
}

// --- For the scheduled task ------------------------------------------------

// A workflow by ID alone. Only for the scheduled task, which Trigger.dev
// calls with the workflow ID we gave it; everything else goes through the org.
export async function getWorkflowForSchedule(workflowId: string) {
  const [workflow] = await db
    .select()
    .from(workflows)
    .where(eq(workflows.id, workflowId))
  return workflow
}
