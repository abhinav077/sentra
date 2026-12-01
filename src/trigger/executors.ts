import type { Stagehand } from "@browserbasehq/stagehand"
import { Resend } from "resend"

// One function per node type in features/workflows/nodes/nodes-registery.ts.
// Each receives the node's field values (with {{references}} already resolved)
// and returns the node's outputs.

export type ExecutorContext = {
  values: Record<string, string>
  getStagehand: () => Promise<Stagehand>
}

type Executor = (ctx: ExecutorContext) => Promise<Record<string, unknown>>

function required(values: Record<string, string>, key: string, label: string) {
  const value = values[key]?.trim()
  if (!value) throw new Error(`${label} is required`)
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
    throw new Error(`"${raw}" is not a valid URL`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`"${raw}" is not an http(s) URL`)
  }
  if (!url.hostname.includes(".") && url.hostname !== "localhost") {
    throw new Error(`"${raw}" is not a valid URL`)
  }
  return url.toString()
}

export const executors: Record<string, Executor> = {
  start: async () => ({ startedAt: new Date().toISOString() }),

  "open-url": async ({ values, getStagehand }) => {
    const url = normalizeUrl(required(values, "url", "URL"))
    const stagehand = await getStagehand()
    const page = stagehand.context.activePage() ?? stagehand.context.pages()[0]
    if (!page) throw new Error("No browser page is available")
    await page.goto(url, { waitUntil: "domcontentloaded" })
    return { url: page.url(), title: await page.title() }
  },

  act: async ({ values, getStagehand }) => {
    const instruction = required(values, "instruction", "Instruction")
    const stagehand = await getStagehand()
    const result = await stagehand.act(instruction)
    if (!result.success) throw new Error(result.message || "Action failed")
    return {
      message: result.message,
      success: result.success,
      url: await currentUrl(stagehand),
    }
  },

  extract: async ({ values, getStagehand }) => {
    const instruction = required(values, "instruction", "Instruction")
    const stagehand = await getStagehand()
    const result = await stagehand.extract(instruction)
    return {
      extraction: result.extraction,
      url: await currentUrl(stagehand),
    }
  },

  observe: async ({ values, getStagehand }) => {
    const instruction = required(values, "instruction", "Instruction")
    const stagehand = await getStagehand()
    const actions = await stagehand.observe(instruction)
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
    if (!apiKey) throw new Error("RESEND_API_KEY is not configured")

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
