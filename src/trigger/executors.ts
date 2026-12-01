import type { Action, Stagehand } from "@browserbasehq/stagehand"
import { logger } from "@trigger.dev/sdk"
import { Resend } from "resend"
import { z } from "zod"

import type { StepState } from "@/features/workflows/lib/execution"
import {
  extractColumns,
  parseExtractFields,
  type ExtractFieldType,
} from "@/features/workflows/lib/extract-fields"
import { countCacheHit, getCachedActions, saveCachedActions } from "./run-store"
import { StepInputError } from "./retry"
import { stepCacheKey } from "./step-cache"

// One function per node type in features/workflows/nodes/nodes-registery.ts.
// Each receives the node's field values (with {{references}} already resolved)
// and returns the node's outputs.

export type ExecutorContext = {
  workflowId: string
  nodeId: string
  values: Record<string, string>
  getStagehand: () => Promise<Stagehand>
  // Whether an Act step may replay its cached action (false on retries).
  useCache: boolean
  // The longest this attempt may take.
  timeoutMs: number
  // Adds details to the step's state (e.g. its cache status).
  note: (details: Pick<StepState, "cache">) => void
}

type Executor = (ctx: ExecutorContext) => Promise<Record<string, unknown>>

function required(values: Record<string, string>, key: string, label: string) {
  const value = values[key]?.trim()
  if (!value) throw new StepInputError(`${label} is required`)
  return value
}

async function currentUrl(stagehand: Stagehand) {
  return stagehand.context.activePage()?.url() ?? ""
}

function normalizeUrl(raw: string) {
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new StepInputError(`"${raw}" is not a valid URL`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new StepInputError(`"${raw}" is not an http(s) URL`)
  }
  if (!url.hostname.includes(".") && url.hostname !== "localhost") {
    throw new StepInputError(`"${raw}" is not a valid URL`)
  }
  return url.toString()
}

// Replays cached actions without the AI. If an action's element has changed,
// Stagehand asks the AI for a new one ("self-heal"), which shows up as a
// different selector in the result.
async function replayActions(
  stagehand: Stagehand,
  cached: Action[],
  timeoutMs: number
) {
  const actions: Action[] = []
  let healed = false
  let message = ""
  for (const action of cached) {
    try {
      const result = await stagehand.act(action, { timeout: timeoutMs })
      if (!result.success)
        return { ok: false as const, message: result.message }
      const resolved = result.actions[0] ?? action
      if (resolved.selector !== action.selector) healed = true
      actions.push({ ...action, selector: resolved.selector })
      message = result.message
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }
  return { ok: true as const, actions, healed, message }
}

// A value the page may not have is null rather than made up. Stagehand maps
// url fields back to the real link targets.
const FIELD_SCHEMAS: Record<ExtractFieldType, () => z.ZodType> = {
  text: () => z.string().nullable(),
  number: () => z.number().nullable(),
  boolean: () => z.boolean().nullable(),
  url: () => z.string().url().nullable(),
}

export const executors: Record<string, Executor> = {
  start: async () => ({ startedAt: new Date().toISOString() }),

  "open-url": async ({ values, getStagehand, timeoutMs }) => {
    const url = normalizeUrl(required(values, "url", "URL"))
    const stagehand = await getStagehand()
    const page = stagehand.context.activePage() ?? stagehand.context.pages()[0]
    if (!page) throw new Error("No browser page is available")
    await page.goto(url, { waitUntil: "domcontentloaded", timeoutMs })
    return { url: page.url(), title: await page.title() }
  },

  act: async ({
    workflowId,
    nodeId,
    values,
    getStagehand,
    useCache,
    timeoutMs,
    note,
  }) => {
    const instruction = required(values, "instruction", "Instruction")
    const stagehand = await getStagehand()
    const target = {
      workflowId,
      nodeId,
      cacheKey: stepCacheKey(instruction, await currentUrl(stagehand)),
    }

    const cached = useCache
      ? await getCachedActions(target).catch((error) => {
          logger.warn("Could not read the step cache", { error: String(error) })
          return undefined
        })
      : undefined

    if (cached?.length) {
      const replay = await replayActions(stagehand, cached, timeoutMs)
      if (replay.ok) {
        note({ cache: replay.healed ? "healed" : "hit" })
        await (
          replay.healed
            ? saveCachedActions(target, replay.actions, true)
            : countCacheHit(target)
        ).catch(() => undefined)
        return {
          message: replay.message,
          success: true,
          url: await currentUrl(stagehand),
        }
      }
      logger.warn("The cached action no longer works; asking the AI", {
        error: replay.message,
      })
    }

    const result = await stagehand.act(instruction, { timeout: timeoutMs })
    if (!result.success) throw new Error(result.message || "Action failed")
    if (result.actions.length) {
      await saveCachedActions(target, result.actions, !!cached).catch((error) =>
        logger.warn("Could not save the step cache", { error: String(error) })
      )
    }
    note({ cache: cached ? "healed" : "miss" })
    return {
      message: result.message,
      success: result.success,
      url: await currentUrl(stagehand),
    }
  },

  extract: async ({ values, getStagehand, timeoutMs }) => {
    const instruction = required(values, "instruction", "Instruction")
    const columns = extractColumns(parseExtractFields(values.fields))
    const stagehand = await getStagehand()

    // Without fields the answer is free text.
    if (columns.length === 0) {
      const result = await stagehand.extract(instruction, {
        timeout: timeoutMs,
      })
      return {
        extraction: result.extraction,
        url: await currentUrl(stagehand),
      }
    }

    // With fields it is a list of rows, one per item found on the page.
    const row = z.object(
      Object.fromEntries(
        columns.map(({ key, name, type }) => [
          key,
          FIELD_SCHEMAS[type]().describe(name),
        ])
      )
    )
    const result = await stagehand.extract(
      instruction,
      z.object({ items: z.array(row) }),
      { timeout: timeoutMs }
    )
    return {
      // Columns in the order the fields were defined.
      extraction: result.items.map((item: Record<string, unknown>) =>
        Object.fromEntries(columns.map(({ key }) => [key, item[key] ?? null]))
      ),
      url: await currentUrl(stagehand),
    }
  },

  observe: async ({ values, getStagehand, timeoutMs }) => {
    const instruction = required(values, "instruction", "Instruction")
    const stagehand = await getStagehand()
    const actions = await stagehand.observe(instruction, {
      timeout: timeoutMs,
    })
    return {
      actions: actions.map(({ description, selector, method }) => ({
        description,
        selector,
        method,
      })),
      url: await currentUrl(stagehand),
    }
  },

  agent: async ({ values, getStagehand }) => {
    const instruction = required(values, "instruction", "Instruction")
    const stagehand = await getStagehand()
    const agent = stagehand.agent()
    const result = await agent.execute({ instruction, maxSteps: 30 })
    if (!result.success) {
      throw new Error(result.message || "The agent could not finish the task")
    }
    return {
      message: result.message,
      success: result.success,
      url: await currentUrl(stagehand),
    }
  },

  "send-email": async ({ values }) => {
    const to = required(values, "to", "To")
    const subject = required(values, "subject", "Subject")
    const body = required(values, "body", "Body")

    const apiKey = process.env.RESEND_API_KEY
    if (!apiKey) throw new StepInputError("RESEND_API_KEY is not configured")

    const resend = new Resend(apiKey)
    const { data, error } = await resend.emails.send({
      from: process.env.EMAIL_FROM ?? "Sentra <onboarding@resend.dev>",
      to: to.split(",").map((address) => address.trim()),
      subject,
      text: body,
    })
    if (error) throw new Error(error.message)
    return { id: data?.id ?? null }
  },
}

// Run before a failed page step is retried. Waits for the page to finish
// loading, then asks the AI whether something unrelated to the step (a cookie
// banner, a newsletter popup, an ad) is covering the page, and closes it.
// Best effort: it never fails the step.
export async function recoverPage(stagehand: Stagehand, instruction: string) {
  const page = stagehand.context.activePage()
  if (!page) return
  await page.waitForLoadState("domcontentloaded", 5000).catch(() => undefined)
  try {
    const [blocker] = await stagehand.observe(
      `A step with the instruction "${instruction}" just failed on this page. ` +
        "If a cookie banner, consent dialog, newsletter popup, ad or other " +
        "overlay that is unrelated to that instruction is covering the page, " +
        "find the button that closes, dismisses or accepts it. Return nothing " +
        "if there is no such overlay, or if the only dialog on the page is " +
        "one the instruction needs.",
      { timeout: 20_000 }
    )
    if (!blocker) return
    logger.info("Closing an overlay before retrying", {
      overlay: blocker.description,
    })
    await stagehand.act(blocker, { timeout: 10_000 })
  } catch (error) {
    logger.warn("Could not check the page for overlays", {
      error: String(error),
    })
  }
}
