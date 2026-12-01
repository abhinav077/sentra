import { createGoogleGenerativeAI } from "@ai-sdk/google"
import type { LanguageModelUsage } from "ai"

import type { TokenUsage } from "@/features/workflows/lib/execution"

// The model behind Sentra's own AI features (the workflow builder, Fix with AI
// and the AI Transform step). It is the model and key the browser steps use,
// so there is one quota and one price list.
export function aiModelName() {
  return process.env.STAGEHAND_MODEL ?? "google/gemini-3.1-flash-lite"
}

export function getAiModel() {
  const apiKey =
    process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY
  if (!apiKey) throw new Error("GEMINI_API_KEY is not configured")

  const [provider, ...rest] = aiModelName().split("/")
  if (provider !== "google" || rest.length === 0) {
    throw new Error(
      `STAGEHAND_MODEL must be a google/… model (got "${aiModelName()}")`
    )
  }
  return createGoogleGenerativeAI({ apiKey })(rest.join("/"))
}

// Reasoning tokens are billed as output.
export function toTokenUsage(usage: LanguageModelUsage): TokenUsage {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: (usage.outputTokens ?? 0) + (usage.reasoningTokens ?? 0),
  }
}
