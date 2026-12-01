// Estimated cost of a run. List prices, so the numbers are estimates: update
// them here when prices or the model change.

import type { TokenUsage } from "./execution"

// USD per 1M tokens, by STAGEHAND_MODEL. Unknown models fall back to default.
const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  "google/gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "google/gemini-3-flash-preview": { input: 0.5, output: 3 },
  default: { input: 0.5, output: 3 },
}

// USD per browser hour (Browserbase pay-as-you-go). Local Chrome is free.
const BROWSERBASE_PER_HOUR = 0.12

export function estimateCostUsd({
  model,
  usage,
  browserSeconds,
  provider,
}: {
  model: string
  usage: TokenUsage
  browserSeconds: number
  provider: "browserbase" | "local"
}) {
  const price = MODEL_PRICES[model] ?? MODEL_PRICES.default
  const ai =
    (usage.inputTokens * price.input + usage.outputTokens * price.output) /
    1_000_000
  const browser =
    provider === "browserbase"
      ? (browserSeconds / 3600) * BROWSERBASE_PER_HOUR
      : 0
  return ai + browser
}

export function formatCost(usd: number) {
  if (usd === 0) return "$0"
  if (usd < 0.0001) return "<$0.0001"
  return `$${usd.toFixed(usd < 0.01 ? 4 : 3)}`
}

export function formatTokens(count: number) {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count)
}
