import { auth } from "@clerk/nextjs/server"

import { REPLAY_LOCKED_MESSAGE } from "@/features/billing/plans"
import { getOrgLimits } from "@/features/billing/server"
import { getRun } from "@/features/workflows/data"
import { getBrowserbase } from "@/lib/browserbase"

// One page's HLS playlist. Browserbase needs our API key for the playlist;
// the video segments it lists are signed URLs the browser fetches directly.
// Held to the same plan rule as the list of pages.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string; pageId: string }> }
) {
  const { orgId } = await auth()
  if (!orgId) return new Response("Unauthorized", { status: 401 })

  if (!(await getOrgLimits(orgId)).replay) {
    return Response.json(
      { error: REPLAY_LOCKED_MESSAGE, upgrade: true },
      { status: 403 }
    )
  }

  const { runId, pageId } = await params
  const run = await getRun(orgId, runId)
  if (!run?.browserSessionId) return new Response("Not found", { status: 404 })

  try {
    const playlist = await getBrowserbase().sessions.replays.retrievePage(
      run.browserSessionId,
      pageId
    )
    return new Response(await playlist.text(), {
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl",
        // The segment URLs carry short-lived tokens.
        "Cache-Control": "private, no-store",
      },
    })
  } catch {
    return new Response("Not found", { status: 404 })
  }
}
