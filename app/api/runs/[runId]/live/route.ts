import { auth } from "@clerk/nextjs/server"

import { getRun } from "@/features/workflows/data"
import { getBrowserbase } from "@/lib/browserbase"

// The live view of a running run's browser. Only members of the run's org
// can get it, and only while the run is in progress.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> }
) {
  const { orgId } = await auth()
  if (!orgId) return new Response("Unauthorized", { status: 401 })

  const { runId } = await params
  const run = await getRun(orgId, runId)
  if (!run?.browserSessionId || run.status !== "running") {
    return new Response("Not found", { status: 404 })
  }

  try {
    const live = await getBrowserbase().sessions.debug(run.browserSessionId)
    return Response.json(
      { url: live.debuggerFullscreenUrl },
      { headers: { "Cache-Control": "private, no-store" } }
    )
  } catch {
    return new Response("Not found", { status: 404 })
  }
}
