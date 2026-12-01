import { getSharedScreenshot } from "@/features/share/data"
import { limitShareRequest, shareNotFound } from "@/features/share/request"

// The screenshot taken after a step of the shared run. Public: the token in
// the URL is the only check, and the run is always the one the share shows.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string; nodeId: string }> }
) {
  const limited = await limitShareRequest(request.headers)
  if (limited) return limited

  const { token, nodeId } = await params
  const screenshot = await getSharedScreenshot(token, nodeId)
  if (!screenshot) return shareNotFound()

  return new Response(Buffer.from(screenshot.image, "base64"), {
    headers: {
      "Content-Type": "image/jpeg",
      // Short, so a link that is turned off stops showing images soon. The
      // page adds the run's start time to the URL, so a newer run isn't
      // served an older run's image.
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex",
    },
  })
}
