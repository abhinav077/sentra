"use server"

import { auth } from "@clerk/nextjs/server"

import { getOrgLimits } from "@/features/billing/server"
import { getWorkflow } from "@/features/workflows/data"
import {
  disableShare,
  enableShare,
  getShare,
  rotateShare,
  setShareRun,
  type ShareInfo,
} from "./data"

// The signed-in user and their org, once the workflow is known to belong to
// that org. Null when it doesn't (or no longer exists).
async function requireWorkflow(workflowId: string) {
  const { orgId, userId } = await auth()
  if (!orgId || !userId) {
    throw new Error("No active organization")
  }

  if (!(await getWorkflow(orgId, workflowId))) return null
  return { orgId, userId }
}

type Failure = { ok: false; message: string }
type ShareResult = { ok: true; share: ShareInfo } | Failure

const NOT_FOUND: Failure = { ok: false, message: "Workflow not found." }
const LINK_OFF: Failure = {
  ok: false,
  message: "The public link is turned off.",
}

// The workflow's public link (null while it is off), and whether the org's
// plan lets visitors watch the recording.
export async function getShareAction(
  workflowId: string
): Promise<{ ok: true; share: ShareInfo | null; replay: boolean } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const [share, limits] = await Promise.all([
    getShare(scope.orgId, workflowId),
    getOrgLimits(scope.orgId),
  ])
  return { ok: true, share: share ?? null, replay: limits.replay }
}

export async function enableShareAction(
  workflowId: string
): Promise<ShareResult> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const share = await enableShare({
    orgId: scope.orgId,
    workflowId,
    createdBy: scope.userId,
  })
  return { ok: true, share }
}

export async function disableShareAction(
  workflowId: string
): Promise<{ ok: true } | Failure> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  await disableShare(scope.orgId, workflowId)
  return { ok: true }
}

// "Create a new link": the old link stops working at once.
export async function rotateShareAction(
  workflowId: string
): Promise<ShareResult> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  const share = await rotateShare(scope.orgId, workflowId)
  return share ? { ok: true, share } : LINK_OFF
}

// Pins the link to one finished run, or (null) back to the latest one.
export async function setShareRunAction(
  workflowId: string,
  runId: string | null
): Promise<ShareResult> {
  const scope = await requireWorkflow(workflowId)
  if (!scope) return NOT_FOUND

  if (!(await getShare(scope.orgId, workflowId))) return LINK_OFF

  const share = await setShareRun(scope.orgId, workflowId, runId)
  return share
    ? { ok: true, share }
    : {
        ok: false,
        message: "That run can't be shared. Pick one that has finished.",
      }
}
