import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import Browserbase, { BadRequestError, NotFoundError } from "@browserbasehq/sdk"

import { parseSessionRef } from "./lib/logins"

// Where a saved login's browser session (its cookies) lives between runs:
// - Browserbase: a Context, which Browserbase loads into the run's browser
//   and saves again when the run ends.
// - Local Chrome: a profile folder on the machine running the worker.
// Used by the run (src/trigger/browser.ts) and by the Saved logins page
// (forget / delete). No Next.js or Trigger.dev imports.

// The OS's folder for data that can be recreated, outside the repository.
function cacheRoot() {
  if (process.env.XDG_CACHE_HOME) return process.env.XDG_CACHE_HOME
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches")
  }
  if (process.platform === "win32") {
    return (
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local")
    )
  }
  return path.join(os.homedir(), ".cache")
}

export function localProfileDir(token: string) {
  return path.join(cacheRoot(), "sentra", "browser-profiles", token)
}

// Whether a Chrome is running with this profile right now. Chrome marks an
// open profile with a "SingletonLock" link named "<host>-<pid>", and a second
// Chrome started on the same folder hands over to the first one and exits.
// (Windows has no such link; there the caller's retry covers it.)
export function isProfileInUse(dir: string) {
  let owner: string
  try {
    owner = fs.readlinkSync(path.join(dir, "SingletonLock"))
  } catch {
    return false
  }
  const dash = owner.lastIndexOf("-")
  const pid = Number(owner.slice(dash + 1))
  // A lock from another machine (a shared disk) can't be checked: stay away.
  if (owner.slice(0, dash) !== os.hostname() || !Number.isInteger(pid)) {
    return true
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function browserbase() {
  const apiKey = process.env.BROWSERBASE_API_KEY
  if (!apiKey) throw new Error("BROWSERBASE_API_KEY is not configured")
  return new Browserbase({ apiKey })
}

// The Browserbase context to start a run's browser with: the saved one if
// Browserbase still has it, otherwise a new, empty one.
export async function ensureBrowserbaseContext(saved: string | undefined) {
  const client = browserbase()
  if (saved) {
    try {
      await client.contexts.retrieve(saved)
      return saved
    } catch (error) {
      // Deleted on Browserbase's side (or never a valid ID): start afresh.
      // Anything else (no network, a bad key) is the caller's to handle.
      if (!(
        error instanceof NotFoundError || error instanceof BadRequestError
      )) {
        throw error
      }
    }
  }
  const created = await client.contexts.create({
    projectId: process.env.BROWSERBASE_PROJECT_ID,
  })
  return created.id
}

// Throws away a kept session: deletes the Browserbase context or the local
// profile folder. Best effort; `stored` is saved_logins.browser_context_id.
export async function forgetBrowserSession(stored: string | null | undefined) {
  const ref = parseSessionRef(stored)
  if (!ref) return
  try {
    if (ref.kind === "local") {
      await fs.promises.rm(localProfileDir(ref.token), {
        recursive: true,
        force: true,
      })
    } else {
      await browserbase().contexts.delete(ref.contextId)
    }
  } catch {
    // The record no longer points at it, so a leftover is never used again.
  }
}
