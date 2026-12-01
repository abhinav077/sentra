import type { Stagehand } from "@browserbasehq/stagehand"

import { evaluateCondition } from "@/features/workflows/lib/control-flow"
import type { Executor } from "./executors"
import { httpRequest } from "./http"
import { sendDiscordMessage, sendSlackMessage } from "./messaging"
import { MAX_WAIT_SECONDS, StepInputError } from "./retry"
import { appendRows, parseServiceAccount } from "./sheets"

// The executors of the steps that don't need the AI: HTTP Request, Condition,
// Wait, Screenshot, Send to Slack, Send to Discord and Google Sheets. (A Loop
// has no executor: the walk in walk.ts repeats its steps.) They are spread
// into `executors` in executors.ts.

function required(values: Record<string, string>, key: string, label: string) {
  const value = values[key]?.trim()
  if (!value) throw new StepInputError(`${label} is required`)
  return value
}

// A step's own network timeout ends a little before the step's, so the error
// is the step's own (which knows whether trying again is safe) rather than
// the generic "timed out".
function networkTimeout(timeoutMs: number) {
  return Math.max(1000, timeoutMs - 2000)
}

type Page = NonNullable<ReturnType<Stagehand["context"]["activePage"]>>

// Screenshots are stored as base64 in Postgres, so they are kept under about
// 1.5MB: quality goes down first, then a full page falls back to the part
// that is visible.
const MAX_SCREENSHOT_BYTES = 1_500_000

async function captureJpeg(page: Page, fullPage: boolean, timeoutMs: number) {
  const timeout = Math.min(timeoutMs, 15_000)
  let jpeg: Buffer | undefined
  for (const quality of [80, 60, 40]) {
    jpeg = await page.screenshot({ type: "jpeg", quality, fullPage, timeout })
    if (jpeg.byteLength <= MAX_SCREENSHOT_BYTES) return { jpeg, fullPage }
  }
  if (fullPage) {
    jpeg = await page.screenshot({ type: "jpeg", quality: 70, timeout })
  }
  return { jpeg: jpeg!, fullPage: false }
}

export const stepExecutors: Record<string, Executor> = {
  "http-request": async ({ values, timeoutMs }) => {
    const method = values.method?.trim().toUpperCase() || "GET"
    try {
      return await httpRequest({
        method,
        url: required(values, "url", "URL"),
        headers: values.headers,
        body: values.body,
        timeoutMs: networkTimeout(timeoutMs),
      })
    } catch (error) {
      // Only a GET is safe to send again. Anything else may already have
      // done its work on the other side, so its failure is final.
      if (method !== "GET" && !(error instanceof StepInputError)) {
        throw new StepInputError(
          error instanceof Error ? error.message : String(error)
        )
      }
      throw error
    }
  },

  // The run continues on the "true" or the "false" output (see walk.ts).
  condition: async ({ values }) => {
    const outcome = evaluateCondition(
      values.left ?? "",
      values.operator ?? "",
      values.right ?? ""
    )
    if ("error" in outcome) throw new StepInputError(outcome.error)
    return { result: outcome.result }
  },

  wait: async ({ values }) => {
    const text = required(values, "seconds", "Seconds")
    const seconds = Number(text)
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new StepInputError(`Seconds must be a number, not "${text}"`)
    }
    if (seconds > MAX_WAIT_SECONDS) {
      throw new StepInputError(
        `A Wait step can pause for at most ${MAX_WAIT_SECONDS} seconds`
      )
    }
    // A plain timer. Trigger.dev's wait.for would checkpoint the run, which
    // drops the connection to the browser.
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    return { seconds }
  },

  // Saves a picture of the current page as this step's screenshot, at a
  // higher quality than the automatic one after each browser step.
  screenshot: async ({ values, getStagehand, saveScreenshot, timeoutMs }) => {
    const stagehand = await getStagehand()
    const page = stagehand.context.activePage()
    if (!page || page.url() === "about:blank") {
      throw new StepInputError(
        "There is no page to capture yet. Put an Open URL step before this one."
      )
    }
    const wantsFullPage = values.area === "full"
    const { jpeg, fullPage } = await captureJpeg(page, wantsFullPage, timeoutMs)
    await saveScreenshot(jpeg)
    return {
      url: page.url(),
      title: await page.title(),
      ...(wantsFullPage && !fullPage
        ? {
            note: "The full page was too large to keep, so this shows the visible part.",
          }
        : {}),
    }
  },

  slack: async ({ values, timeoutMs }) =>
    sendSlackMessage({
      webhookUrl: required(values, "webhookUrl", "Webhook URL"),
      message: required(values, "message", "Message"),
      timeoutMs: networkTimeout(timeoutMs),
    }),

  discord: async ({ values, timeoutMs }) =>
    sendDiscordMessage({
      webhookUrl: required(values, "webhookUrl", "Webhook URL"),
      message: required(values, "message", "Message"),
      // Each part of a long message gets its own share of the time.
      timeoutMs: Math.floor(networkTimeout(timeoutMs) / 5),
    }),

  "google-sheets": async ({ values, timeoutMs }) => {
    // Checked first, so a missing key fails before anything else is tried.
    const account = parseServiceAccount(process.env.GOOGLE_SERVICE_ACCOUNT_JSON)
    return appendRows({
      account,
      spreadsheet: required(values, "spreadsheet", "Spreadsheet"),
      sheet: values.sheet,
      rows: required(values, "rows", "Rows"),
      timeoutMs: networkTimeout(timeoutMs),
    })
  },
}
