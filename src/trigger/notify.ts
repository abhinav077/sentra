import { logger } from "@trigger.dev/sdk"
import { Resend } from "resend"

import type { RunState, RunTrigger } from "@/features/workflows/lib/execution"
import {
  buildRunMessage,
  isSlackWebhookUrl,
  postToSlack,
  shouldNotify,
} from "@/features/workflows/lib/notifications"
import { getRunNotification } from "@/features/workflows/notification-store"

export type FinishedRun = {
  runId: string
  workflowId: string
  orgId: string
  status: "completed" | "failed"
  error?: string
  trigger: RunTrigger
  state: RunState
}

type Email = { to: string[]; subject: string; text: string }

// How one channel went: "none" = not set up for this workflow, "skipped" =
// set up but the server can't send (no RESEND_API_KEY).
type Outcome = "none" | "sent" | "skipped" | "failed"

export type NotifyResult = { email: Outcome; slack: Outcome }

// Where the app is served, for the link back to the workflow.
function appUrl() {
  return (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "")
}

// Sends an email through Resend, like the Send Email step.
async function sendWithResend(email: Email): Promise<Outcome> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    logger.warn(
      "RESEND_API_KEY is not configured, so the run's email notification was skipped"
    )
    return "skipped"
  }
  const { error } = await new Resend(apiKey).emails.send({
    from: process.env.EMAIL_FROM ?? "Sentra <onboarding@resend.dev>",
    ...email,
  })
  if (error) throw new Error(error.message)
  return "sent"
}

// Sends a finished run's notifications as the workflow's settings ask: an
// email, a Slack message, both or nothing. One channel failing doesn't stop
// the other. `send` lets a test stand in for Resend and for the network.
export async function sendRunNotifications(
  run: FinishedRun,
  send: {
    email?: (email: Email) => Promise<Outcome>
    fetch?: typeof fetch
  } = {}
): Promise<NotifyResult> {
  const result: NotifyResult = { email: "none", slack: "none" }

  const workflow = await getRunNotification(run.workflowId)
  if (!workflow || !shouldNotify(workflow.on, run.status)) return result

  const failedId = run.state.order.find(
    (id) => run.state.steps[id]?.status === "failed"
  )
  const failedNode = workflow.graph?.nodes.find((node) => node.id === failedId)
  const message = buildRunMessage({
    workflowName: workflow.name,
    status: run.status,
    failedStep: failedNode?.data.title,
    error: run.error,
    durationMs: Object.values(run.state.steps).reduce(
      (sum, step) => sum + (step.durationMs ?? 0),
      0
    ),
    trigger: run.trigger,
    url: `${appUrl()}/workflows/${run.workflowId}`,
  })

  if (workflow.emails.ok && workflow.emails.emails.length > 0) {
    try {
      result.email = await (send.email ?? sendWithResend)({
        to: workflow.emails.emails,
        subject: message.subject,
        text: message.text,
      })
    } catch (error) {
      result.email = "failed"
      logger.error("Could not send the run's email notification", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // Checked again here: only Slack is ever called with a saved URL.
  if (workflow.slackWebhook && isSlackWebhookUrl(workflow.slackWebhook)) {
    const posted = await postToSlack(
      workflow.slackWebhook,
      message.slackText,
      send.fetch
    )
    result.slack = posted.ok ? "sent" : "failed"
    if (!posted.ok) {
      logger.error("Could not send the run's Slack notification", {
        error: posted.message,
      })
    }
  }

  return result
}

// Called by run-workflow once a run has completed or failed (not when it was
// stopped). Sends the workflow's notifications. Never throws, so a problem
// here can't fail the run.
export async function notifyRunFinished(run: FinishedRun): Promise<void> {
  try {
    const result = await sendRunNotifications(run)
    if (result.email !== "none" || result.slack !== "none") {
      logger.info("Run notifications", result)
    }
  } catch (error) {
    logger.error("Could not send the run's notifications", {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
