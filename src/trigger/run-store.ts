import type { Action } from "@browserbasehq/stagehand"
import { and, eq, sql } from "drizzle-orm"

import { db } from "@/lib/db"
import {
  runScreenshots,
  stepCache,
  workflowRuns,
  type WorkflowRunStatus,
} from "@/lib/db/schema"
import type {
  RunInputs,
  RunState,
  RunTrigger,
} from "@/features/workflows/lib/execution"

// Database writes made by the run-workflow task.

export async function ensureRunRow(run: {
  id: string
  workflowId: string
  orgId: string
  triggeredBy?: string
  trigger?: RunTrigger
  inputs?: RunInputs
}) {
  // The server action inserts this row too; whichever runs first wins.
  await db
    .insert(workflowRuns)
    .values({ ...run, status: "running" })
    .onConflictDoNothing()
}

// Saved as soon as the browser starts so the live view can find the session.
export async function setRunBrowser(
  runId: string,
  provider: string,
  sessionId: string | undefined
) {
  await db
    .update(workflowRuns)
    .set({ browserProvider: provider, browserSessionId: sessionId ?? null })
    .where(eq(workflowRuns.id, runId))
}

export async function saveScreenshot(
  runId: string,
  nodeId: string,
  jpeg: Buffer
) {
  await db
    .insert(runScreenshots)
    .values({ runId, nodeId, image: jpeg.toString("base64") })
    .onConflictDoUpdate({
      target: [runScreenshots.runId, runScreenshots.nodeId],
      set: { image: jpeg.toString("base64"), createdAt: new Date() },
    })
}

export async function finishRunRow(
  runId: string,
  status: WorkflowRunStatus,
  state: RunState,
  error?: string
) {
  await db
    .update(workflowRuns)
    .set({
      status,
      state,
      error: error ?? null,
      browserProvider: state.browser?.provider ?? null,
      browserSessionId: state.browser?.sessionId ?? null,
      inputTokens: state.usage?.inputTokens ?? 0,
      outputTokens: state.usage?.outputTokens ?? 0,
      browserSeconds: state.browserSeconds ?? 0,
      costUsd: state.costUsd ?? 0,
      finishedAt: new Date(),
    })
    .where(eq(workflowRuns.id, runId))
}

// Step cache: what an Act step resolved to, replayed without the AI.

type CacheTarget = { workflowId: string; nodeId: string; cacheKey: string }

function cacheWhere({ workflowId, nodeId, cacheKey }: CacheTarget) {
  return and(
    eq(stepCache.workflowId, workflowId),
    eq(stepCache.nodeId, nodeId),
    eq(stepCache.cacheKey, cacheKey)
  )
}

export async function getCachedActions(target: CacheTarget) {
  const [row] = await db
    .select({ actions: stepCache.actions })
    .from(stepCache)
    .where(cacheWhere(target))
    .limit(1)
  return row?.actions
}

export async function saveCachedActions(
  target: CacheTarget,
  actions: Action[],
  healed: boolean
) {
  await db
    .insert(stepCache)
    .values({ ...target, actions })
    .onConflictDoUpdate({
      target: [stepCache.workflowId, stepCache.nodeId, stepCache.cacheKey],
      set: {
        actions,
        updatedAt: new Date(),
        ...(healed ? { heals: sql`${stepCache.heals} + 1` } : {}),
      },
    })
}

export async function countCacheHit(target: CacheTarget) {
  await db
    .update(stepCache)
    .set({ hits: sql`${stepCache.hits} + 1` })
    .where(cacheWhere(target))
}
