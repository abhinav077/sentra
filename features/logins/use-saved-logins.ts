"use client"

import { useAuth } from "@clerk/nextjs"
import { useCallback, useEffect, useSyncExternalStore } from "react"

import { listLoginsAction } from "./actions"
import type { SavedLoginSummary } from "./data"

// The org's saved logins on the client, loaded once and shared by every Log
// in step on the canvas and the picker in the Editor. Kept per org, because
// the cache outlives a switch to another organization.

type Entry = {
  logins?: SavedLoginSummary[]
  failed?: boolean
  loadedAt: number
}

const cache = new Map<string, Entry>()
const loading = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

// How long a loaded list is used before it is fetched again.
const FRESH_MS = 30_000

function publish(orgId: string, entry: Entry) {
  cache.set(orgId, entry)
  listeners.forEach((listener) => listener())
}

function load(orgId: string, force = false) {
  const entry = cache.get(orgId)
  // A failed load counts as recent too, so it isn't retried in a loop.
  if (!force && entry && Date.now() - entry.loadedAt < FRESH_MS) return
  if (loading.has(orgId)) return

  loading.set(
    orgId,
    listLoginsAction()
      .then((logins) => publish(orgId, { logins, loadedAt: Date.now() }))
      // Keep showing the last list if a refresh fails.
      .catch(() =>
        publish(orgId, {
          logins: cache.get(orgId)?.logins,
          failed: true,
          loadedAt: Date.now(),
        })
      )
      .finally(() => loading.delete(orgId))
  )
}

// Call after adding, changing or deleting a login, so pickers load the new
// list the next time they are shown.
export function invalidateSavedLogins() {
  cache.clear()
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export type SavedLoginsStatus = "loading" | "ready" | "failed" | "signed-out"

// `watch` also reloads the list when the tab gets focus again, for the picker:
// its "Manage saved logins" link opens in another tab.
export function useSavedLogins({ watch = false } = {}) {
  const { orgId, isLoaded } = useAuth()
  const entry = useSyncExternalStore(
    subscribe,
    () => (orgId ? cache.get(orgId) : undefined),
    () => undefined
  )

  useEffect(() => {
    if (!orgId) return
    load(orgId)
    if (!watch) return
    const onFocus = () => load(orgId, true)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
    // `entry` is a dependency so a cleared cache is loaded again.
  }, [orgId, watch, entry])

  const reload = useCallback(() => {
    if (orgId) load(orgId, true)
  }, [orgId])

  const status: SavedLoginsStatus =
    isLoaded && !orgId
      ? "signed-out"
      : entry?.logins
        ? "ready"
        : entry?.failed
          ? "failed"
          : "loading"

  return { logins: entry?.logins, status, reload }
}
