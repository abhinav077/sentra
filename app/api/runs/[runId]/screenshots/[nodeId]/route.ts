import { auth } from "@clerk/nextjs/server"

import { getRunScreenshot } from "@/features/workflows/data"

// The screenshot taken after a step. Only members of the run's org can see it.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string; nodeId: string }> }
) {
  const { orgId } = await auth()
  if (!orgId) {
    return new Response("Unauthorized", { status: 401 })
  }

  const { runId, nodeId } = await params
  const screenshot = await getRunScreenshot(orgId, runId, nodeId)
  if (!screenshot) {
    return new Response("Not found", { status: 404 })
  }

  return new Response(Buffer.from(screenshot.image, "base64"), {
    headers: {
      "Content-Type": "image/jpeg",
      // A step's screenshot never changes once the run has moved on.
      "Cache-Control": "private, max-age=86400",
    },
  })
}
