import { and, desc, eq, ne } from "drizzle-orm"

import { getOrgLimits } from "@/features/billing/server"
import { nodeRegistry } from "@/features/workflows/nodes/nodes-registery"
import { getWorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import { db } from "@/lib/db"
import {
  runScreenshots,
  workflowRuns,
  workflowShares,
  workflows,
  type WorkflowShare,
} from "@/lib/db/schema"
import { randomToken } from "@/lib/secrets"
import {
  isShareToken,
  redactGraph,
  redactRun,
  secretValues,
  type PublicGraph,
  type PublicRun,
} from "./lib"

// ---------------------------------------------------------------------------
// For the workflow's owners (every query is scoped to the org). Callers check
// that the workflow belongs to the org before turning a link on.
// ---------------------------------------------------------------------------

// A share as the editor shows it.
export type ShareInfo = Pick<WorkflowShare, "token" | "runId" | "createdAt">

const shareInfo = {
  token: workflowShares.token,
  runId: workflowShares.runId,
  createdAt: workflowShares.createdAt,
}

function scope(orgId: string, workflowId: string) {
  return and(
    eq(workflowShares.orgId, orgId),
    eq(workflowShares.workflowId, workflowId)
  )
}

export async function getShare(
  orgId: string,
  workflowId: string
): Promise<ShareInfo | undefined> {
  const [share] = await db
    .select(shareInfo)
    .from(workflowShares)
    .where(scope(orgId, workflowId))
  return share
}

// Turns the public link on. A workflow has one link at most, so this returns
// the existing one when it is already on.
export async function enableShare(
  share: Pick<
    typeof workflowShares.$inferInsert,
    "orgId" | "workflowId" | "createdBy"
  >
): Promise<ShareInfo> {
  const [created] = await db
    .insert(workflowShares)
    .values({ ...share, token: randomToken() })
    .onConflictDoNothing({ target: workflowShares.workflowId })
    .returning(shareInfo)
  if (created) return created

  const existing = await getShare(share.orgId, share.workflowId)
  if (!existing) throw new Error("Unable to create the share link")
  return existing
}

// Replaces the token, so the old link stops working. Undefined when the link
// is off.
export async function rotateShare(orgId: string, workflowId: string) {
  const [share] = await db
    .update(workflowShares)
    .set({ token: randomToken(), createdAt: new Date() })
    .where(scope(orgId, workflowId))
    .returning(shareInfo)
  return share
}

// Chooses the run the link shows: a finished run of this workflow, or null
// for "the latest finished run". Undefined when the link is off or the run
// can't be shown.
export async function setShareRun(
  orgId: string,
  workflowId: string,
  runId: string | null
) {
  if (runId !== null) {
    const [run] = await db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.id, runId),
          eq(workflowRuns.orgId, orgId),
          eq(workflowRuns.workflowId, workflowId),
          ne(workflowRuns.status, "running")
        )
      )
    if (!run) return undefined
  }

  const [share] = await db
    .update(workflowShares)
    .set({ runId })
    .where(scope(orgId, workflowId))
    .returning(shareInfo)
  return share
}

// Turns the link off. Returns whether there was one.
export async function disableShare(orgId: string, workflowId: string) {
  const removed = await db
    .delete(workflowShares)
    .where(scope(orgId, workflowId))
    .returning({ workflowId: workflowShares.workflowId })
  return removed.length > 0
}

// ---------------------------------------------------------------------------
// For the public page and its routes: found by the token alone.
// ---------------------------------------------------------------------------

// The share, its workflow and the run it shows. Server-side only: this holds
// IDs and the unredacted graph, so it is never sent to the browser as is.
export async function resolveShare(token: string) {
  if (!isShareToken(token)) return undefined

  const [found] = await db
    .select({
      share: workflowShares,
      workflow: { name: workflows.name, graph: workflows.graph },
    })
    .from(workflowShares)
    .innerJoin(
      workflows,
      and(
        eq(workflows.id, workflowShares.workflowId),
        eq(workflows.orgId, workflowShares.orgId)
      )
    )
    .where(eq(workflowShares.token, token))
  if (!found) return undefined

  const { share, workflow } = found
  const finishedRunOfWorkflow = and(
    eq(workflowRuns.workflowId, share.workflowId),
    eq(workflowRuns.orgId, share.orgId),
    ne(workflowRuns.status, "running")
  )

  // The pinned run, or the latest finished one. A pinned run is only ever a
  // run of this workflow; if it is gone, the latest one is shown instead.
  const [pinned] = share.runId
    ? await db
        .select()
        .from(workflowRuns)
        .where(and(finishedRunOfWorkflow, eq(workflowRuns.id, share.runId)))
    : []
  const [run] = pinned
    ? [pinned]
    : await db
        .select()
        .from(workflowRuns)
        .where(finishedRunOfWorkflow)
        .orderBy(desc(workflowRuns.startedAt))
        .limit(1)

  return { share, workflow, run }
}

type ResolvedShare = NonNullable<Awaited<ReturnType<typeof resolveShare>>>

// Whether the shared run has a recording visitors may watch: it ran in a
// cloud browser, and the org's plan includes replay.
export async function canReplay({ share, run }: ResolvedShare) {
  if (run?.browserProvider !== "browserbase" || !run.browserSessionId) {
    return false
  }
  return (await getOrgLimits(share.orgId)).replay
}

// Everything the public page shows, already redacted.
export type SharedWorkflow = {
  name: string
  graph: PublicGraph
  run: PublicRun | null
}

export async function getSharedWorkflow(
  token: string
): Promise<SharedWorkflow | undefined> {
  const resolved = await resolveShare(token)
  if (!resolved) return undefined

  const graph = getWorkflowGraph(resolved.workflow.graph)
  const { run } = resolved
  return {
    name: resolved.workflow.name,
    graph: redactGraph(graph, nodeRegistry),
    run: run
      ? redactRun(
          run,
          await canReplay(resolved),
          secretValues(graph, nodeRegistry)
        )
      : null,
  }
}

// A step's screenshot from the shared run. The run is always the share's own;
// no run ID comes from the visitor.
export async function getSharedScreenshot(token: string, nodeId: string) {
  const resolved = await resolveShare(token)
  if (!resolved?.run) return undefined

  const [row] = await db
    .select({ image: runScreenshots.image })
    .from(runScreenshots)
    .where(
      and(
        eq(runScreenshots.runId, resolved.run.id),
        eq(runScreenshots.nodeId, nodeId)
      )
    )
  return row
}

// The Browserbase session of the shared run, when its recording may be
// watched. Undefined otherwise.
export async function getSharedReplaySession(token: string) {
  const resolved = await resolveShare(token)
  if (!resolved || !(await canReplay(resolved))) return undefined
  return resolved.run?.browserSessionId ?? undefined
}
