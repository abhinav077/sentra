import { auth } from "@clerk/nextjs/server"

import { REPLAY_LOCKED_MESSAGE } from "@/features/billing/plans"
import { getOrgLimits } from "@/features/billing/server"
import { getRun } from "@/features/workflows/data"
import { getBrowserbase } from "@/lib/browserbase"

// The pages of a run's session recording. Each page has its own HLS playlist,
// served by ./[pageId]. Only members of the run's org can see it, and only
// on a plan that includes replay.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> }
) {
  const { orgId } = await auth()
  if (!orgId) return new Response("Unauthorized", { status: 401 })

  if (!(await getOrgLimits(orgId)).replay) {
    return Response.json(
      { error: REPLAY_LOCKED_MESSAGE, upgrade: true },
      { status: 403 }
    )
  }

  const { runId } = await params
  const run = await getRun(orgId, runId)
  if (!run?.browserSessionId) return new Response("Not found", { status: 404 })

  try {
    const replay = await getBrowserbase().sessions.replays.retrieve(
      run.browserSessionId
    )
    return Response.json({
      pages: replay.pages.map(({ pageId, startTimeMs, endTimeMs }) => ({
        pageId,
        startTimeMs,
        endTimeMs,
      })),
    })
  } catch {
    // Recordings take a little while to process after the session ends.
    return Response.json(
      { error: "The recording isn't ready yet. Try again in a minute." },
      { status: 404 }
    )
  }
}
