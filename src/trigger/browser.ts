import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { Stagehand } from "@browserbasehq/stagehand"
import { logger } from "@trigger.dev/sdk"

import {
  ensureBrowserbaseContext,
  forgetBrowserSession,
  isProfileInUse,
  localProfileDir,
} from "@/features/logins/browser-session"
import { getLogin, setLoginSession } from "@/features/logins/data"
import { localSessionRef, parseSessionRef } from "@/features/logins/lib/logins"
import { randomToken } from "@/lib/secrets"

// Where the workflow's browser runs:
// - "browserbase" (default): a cloud browser with recording, replay and a
//   live view. Uses Browserbase minutes.
// - "local": a Chrome on the machine running the Trigger.dev worker. Free, so
//   it's the mode for development and benchmarks. No replay or live view.
export type BrowserProvider = "browserbase" | "local"

export function getBrowserProvider(): BrowserProvider {
  return process.env.BROWSER_PROVIDER === "local" ? "local" : "browserbase"
}

// A saved login's browser session (its cookies), kept between runs so the
// site stays signed in: a Browserbase context, or a Chrome profile folder for
// the local browser.
export type KeptSession = { loginId: string; isNew: boolean } & (
  | { kind: "browserbase"; contextId: string }
  | { kind: "local"; userDataDir: string }
)

export function createStagehand(
  provider = getBrowserProvider(),
  options: {
    // Browserbase: the context to start the browser from.
    session?: KeptSession
    // Local: a Chrome that is already running (see launchProfileChrome), to
    // attach to instead of starting one. `chrome.quitting` is set once that
    // Chrome has been asked to quit.
    cdpUrl?: string
    chrome?: { quitting: boolean }
    // The run types a saved password into the page: keep Browserbase from
    // storing the browser's own logs (which include what pages send).
    typesSecrets?: boolean
  } = {}
) {
  const { session, cdpUrl, chrome, typesSecrets } = options
  const common = {
    model: process.env.STAGEHAND_MODEL ?? "google/gemini-3.1-flash-lite",
    verbose: 1 as const,
    // Stagehand's default logger (pino) starts a helper thread from a file
    // that doesn't exist inside the Trigger.dev bundle, crashing the run.
    // Send its logs to the Trigger.dev run log instead.
    disablePino: true,
    logger: (line: { level?: number; message: string; category?: string }) => {
      // Stagehand reports a browser that goes away as an error, also when we
      // asked it to quit.
      if (chrome?.quitting && /CDP transport closed/.test(line.message)) return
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
        // Without one, Stagehand starts a Chrome with a temporary profile
        // that is deleted when the run ends.
        ...(cdpUrl ? { cdpUrl } : {}),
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
      browserSettings: {
        // Recording powers session replay.
        recordSession: true,
        // persist: the context is saved again when the session ends.
        ...(session?.kind === "browserbase"
          ? { context: { id: session.contextId, persist: true } }
          : {}),
        ...(typesSecrets ? { logSession: false } : {}),
      },
    },
  })
}

const CHROME_PATHS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
]

// Written into a profile folder: the worker process that has it open.
const OWNER_FILE = "sentra-worker.pid"

// Starts a Chrome on a kept profile folder and returns how to reach and stop
// it. Stagehand's own launcher isn't used for this: started a second time on
// the same profile, Chrome picks its own debugging port, and that launcher
// keeps waiting on the one it asked for. Here Chrome always picks the port
// and writes it to the profile's DevToolsActivePort file.
async function launchProfileChrome(userDataDir: string) {
  const executable =
    process.env.CHROME_PATH || CHROME_PATHS.find((file) => fs.existsSync(file))
  if (!executable) throw new Error("No Chrome was found (set CHROME_PATH)")

  const portFile = path.join(userDataDir, "DevToolsActivePort")
  fs.rmSync(portFile, { force: true })
  const chrome = spawn(
    executable,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--remote-allow-origins=*",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-dev-shm-usage",
      "--disable-features=SitePerProcess,Translate",
      "--password-store=basic",
      "--use-mock-keychain",
      "--window-size=1280,807",
      ...(process.env.LOCAL_BROWSER_HEADLESS !== "false"
        ? ["--headless=new"]
        : []),
      "about:blank",
    ],
    { stdio: "ignore" }
  )
  const exited = new Promise<void>((resolve) => {
    chrome.once("exit", () => resolve())
    chrome.once("error", () => resolve())
  })
  // So a later run can tell a browser that is in use from one left behind by
  // a worker that died (see releaseAbandonedProfile).
  fs.writeFileSync(path.join(userDataDir, OWNER_FILE), String(process.pid))

  // Waits for Chrome to exit, and kills it if it hasn't after `graceMs`.
  const stop = async (graceMs: number) => {
    const timer = setTimeout(() => chrome.kill("SIGKILL"), graceMs)
    await exited
    clearTimeout(timer)
  }

  for (let waited = 0; waited < 15_000; waited += 100) {
    if (chrome.exitCode !== null) break
    try {
      const [port, wsPath] = fs
        .readFileSync(portFile, "utf8")
        .trim()
        .split("\n")
      if (port && wsPath) {
        return { cdpUrl: `ws://127.0.0.1:${port}${wsPath}`, stop }
      }
    } catch {
      // Not written yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await stop(0)
  throw new Error("Chrome did not start on the saved profile")
}

// A profile that looks in use may belong to a worker that crashed and left
// its Chrome running. If so, stop that Chrome so the profile is free again.
function releaseAbandonedProfile(userDataDir: string) {
  try {
    const owner = Number(
      fs.readFileSync(path.join(userDataDir, OWNER_FILE), "utf8")
    )
    try {
      process.kill(owner, 0)
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false
    }
    const lock = fs.readlinkSync(path.join(userDataDir, "SingletonLock"))
    process.kill(Number(lock.slice(lock.lastIndexOf("-") + 1)), "SIGKILL")
    return true
  } catch {
    return false
  }
}

// Finds (or sets up) the kept session of a saved login. Returns nothing when
// the run should use a throwaway browser instead: the login was deleted or
// belongs to another org, or its local profile is open in another run.
async function findKeptSession(
  provider: BrowserProvider,
  orgId: string,
  loginId: string
): Promise<KeptSession | undefined> {
  const login = await getLogin(orgId, loginId)
  if (!login) return undefined
  const stored = login.browserContextId
  const ref = parseSessionRef(stored)

  // Saves a new session on the login, unless another run that started at the
  // same moment saved one first; then that one is used.
  const claim = async (next: string) => {
    if (await setLoginSession(orgId, loginId, stored, next)) {
      // What was stored before belongs to the other provider.
      await forgetBrowserSession(stored)
      return { ref: parseSessionRef(next), isNew: true }
    }
    await forgetBrowserSession(next)
    const again = await getLogin(orgId, loginId)
    return { ref: parseSessionRef(again?.browserContextId), isNew: false }
  }

  if (provider === "local") {
    const local =
      ref?.kind === "local"
        ? { ref, isNew: false }
        : await claim(localSessionRef(randomToken(12)))
    if (local.ref?.kind !== "local") return undefined

    const userDataDir = localProfileDir(local.ref.token)
    // Chrome locks its profile folder, so two runs can't share it.
    if (isProfileInUse(userDataDir) && !releaseAbandonedProfile(userDataDir)) {
      logger.warn(
        "Another run is using this login's saved browser session; this run signs in with a temporary one"
      )
      return undefined
    }
    const isNew = local.isNew || !fs.existsSync(userDataDir)
    fs.mkdirSync(userDataDir, { recursive: true })
    return { loginId, kind: "local", userDataDir, isNew }
  }

  // Browserbase: reuse the login's context, or make one if it has none or
  // Browserbase no longer knows it.
  const saved = ref?.kind === "browserbase" ? ref.contextId : undefined
  const contextId = await ensureBrowserbaseContext(saved)
  if (contextId === saved) {
    return { loginId, kind: "browserbase", contextId, isNew: false }
  }
  const claimed = await claim(contextId)
  if (claimed.ref?.kind !== "browserbase") return undefined
  return {
    loginId,
    kind: "browserbase",
    contextId: claimed.ref.contextId,
    isNew: claimed.isNew,
  }
}

const keptSessions = new WeakMap<Stagehand, KeptSession>()

// The kept session a browser started from, if any (see openBrowser).
export function keptSessionOf(stagehand: Stagehand) {
  return keptSessions.get(stagehand)
}

// Starts the run's browser. With `loginId` (the saved login of the run's
// first Log in step) it starts from that login's kept session, so a site
// signed in to by an earlier run is still signed in. A run has one browser
// and so one kept session: other Log in steps in the same run sign in again.
//
// A kept session that can't be used never fails the run: the browser then
// starts empty and the Log in step signs in as usual.
export async function openBrowser(options: {
  provider: BrowserProvider
  orgId: string
  loginId?: string
  // Called with the browser before it starts, so a run that is cancelled
  // meanwhile can close it.
  onCreate?: (stagehand: Stagehand) => void
}) {
  const { provider, orgId, loginId, onCreate } = options

  const session = loginId
    ? await findKeptSession(provider, orgId, loginId).catch((error) => {
        logger.warn("Could not prepare the login's saved browser session", {
          error: String(error),
        })
        return undefined
      })
    : undefined

  const start = async (kept?: KeptSession) => {
    const chrome =
      kept?.kind === "local"
        ? await launchProfileChrome(kept.userDataDir)
        : undefined
    const state = { quitting: false }
    const stagehand = createStagehand(provider, {
      session: kept,
      cdpUrl: chrome?.cdpUrl,
      chrome: state,
      typesSecrets: !!loginId,
    })
    if (chrome) {
      // Stagehand only disconnects from a Chrome it didn't start, so closing
      // the browser has to stop that Chrome too. It is asked to quit rather
      // than killed: quitting is when Chrome writes its cookies to disk
      // (otherwise only every 30 seconds), so a sign-in made a moment ago
      // would be lost.
      const close = stagehand.close.bind(stagehand)
      stagehand.close = async (options) => {
        state.quitting = true
        try {
          await stagehand.context.conn.send("Browser.close")
          await chrome.stop(5000)
        } catch {
          // Not connected (any more): Chrome is stopped below.
        }
        await close(options).finally(() => chrome.stop(0))
      }
    }
    onCreate?.(stagehand)
    try {
      await stagehand.init()
    } catch (error) {
      await stagehand.close().catch(() => undefined)
      throw error
    }
    if (kept) keptSessions.set(stagehand, kept)
    return stagehand
  }

  if (!session) return start()
  try {
    return await start(session)
  } catch (error) {
    // Usually a profile that another run opened in the same instant (Chrome
    // then hands over to that one and exits), or a context Browserbase
    // rejects.
    logger.warn(
      "The login's saved browser session couldn't be opened; starting an empty browser",
      { error: String(error) }
    )
    return start()
  }
}
