import { getSharedReplaySession } from "@/features/share/data"
import { limitShareRequest, shareNotFound } from "@/features/share/request"
import { getBrowserbase } from "@/lib/browserbase"

// One page's HLS playlist from the shared run's recording. Browserbase needs
// our API key for the playlist; the video segments it lists are signed URLs
// the browser fetches directly.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string; pageId: string }> }
) {
  const limited = await limitShareRequest(request.headers)
  if (limited) return limited

  const { token, pageId } = await params
  // Page IDs come from ../route.ts; anything else isn't one.
  if (!/^[\w-]{1,100}$/.test(pageId)) return shareNotFound()

  const sessionId = await getSharedReplaySession(token)
  if (!sessionId) return shareNotFound()

  try {
    const playlist = await getBrowserbase().sessions.replays.retrievePage(
      sessionId,
      pageId
    )
    return new Response(await playlist.text(), {
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl",
        // The segment URLs carry short-lived tokens.
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
      },
    })
  } catch {
    return shareNotFound()
  }
}
