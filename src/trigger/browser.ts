import { Stagehand } from "@browserbasehq/stagehand"
import { logger } from "@trigger.dev/sdk"

// Where the workflow's browser runs:
// - "browserbase" (default): a cloud browser with recording, replay and a
//   live view. Uses Browserbase minutes.
// - "local": a Chrome on the machine running the Trigger.dev worker. Free, so
//   it's the mode for development and benchmarks. No replay or live view.
export type BrowserProvider = "browserbase" | "local"

export function getBrowserProvider(): BrowserProvider {
  return process.env.BROWSER_PROVIDER === "local" ? "local" : "browserbase"
}

export function createStagehand(provider = getBrowserProvider()) {
  const common = {
    model: process.env.STAGEHAND_MODEL ?? "google/gemini-3-flash-preview",
    verbose: 1 as const,
    // Stagehand's default logger (pino) starts a helper thread from a file
    // that doesn't exist inside the Trigger.dev bundle, crashing the run.
    // Send its logs to the Trigger.dev run log instead.
    disablePino: true,
    logger: (line: { level?: number; message: string; category?: string }) => {
      if (line.level === 0)
        logger.error(line.message, { category: line.category })
      else if (line.level === 1)
        logger.info(line.message, { category: line.category })
    },
  }

  if (provider === "local") {
    return new Stagehand({
      ...common,
      env: "LOCAL",
      localBrowserLaunchOptions: {
        headless: process.env.LOCAL_BROWSER_HEADLESS !== "false",
        executablePath: process.env.CHROME_PATH || undefined,
        viewport: { width: 1280, height: 720 },
      },
    })
  }

  const apiKey = process.env.BROWSERBASE_API_KEY
  const projectId = process.env.BROWSERBASE_PROJECT_ID
  if (!apiKey || !projectId) {
    throw new Error(
      "BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID must be configured (or set BROWSER_PROVIDER=local)"
    )
  }

  return new Stagehand({
    ...common,
    env: "BROWSERBASE",
    apiKey,
    projectId,
    browserbaseSessionCreateParams: {
      projectId,
      // Recording powers session replay.
      browserSettings: { recordSession: true },
    },
  })
}
