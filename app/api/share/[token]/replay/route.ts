import { getSharedReplaySession } from "@/features/share/data"
import { limitShareRequest, shareNotFound } from "@/features/share/request"
import { getBrowserbase } from "@/lib/browserbase"

// The pages of the shared run's session recording. Each page has its own HLS
// playlist, served by ./[pageId]. Public: the token is the only check, and
// the recording is only offered when the org's plan includes replay.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const limited = await limitShareRequest(request.headers)
  if (limited) return limited

  const { token } = await params
  const sessionId = await getSharedReplaySession(token)
  if (!sessionId) return shareNotFound()

  try {
    const replay = await getBrowserbase().sessions.replays.retrieve(sessionId)
    return Response.json(
      {
        pages: replay.pages.map(({ pageId, startTimeMs, endTimeMs }) => ({
          pageId,
          startTimeMs,
          endTimeMs,
        })),
      },
      { headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } }
    )
  } catch {
    // Recordings take a little while to process after the session ends.
    return Response.json(
      { error: "The recording isn't ready yet. Try again in a minute." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    )
  }
}
