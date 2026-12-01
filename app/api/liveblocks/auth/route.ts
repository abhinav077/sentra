import { auth, currentUser } from "@clerk/nextjs/server"
import { getLiveblocks } from "@/lib/liveblocks"

export async function POST() {
  const { orgId, userId } = await auth()

  if (!userId || !orgId) {
    return new Response("Unauthorized", { status: 401 })
  }

  const user = await currentUser()
  const name =
    user?.fullName ??
    user?.username ??
    user?.primaryEmailAddress?.emailAddress ??
    userId

  const liveblocks = getLiveblocks()
  const { body, status } = await liveblocks.identifyUser(
    {
      userId,
      groupIds: [orgId],
      organizationId: orgId,
    },
    {
      userInfo: { name, avatar: user?.imageUrl },
    }
  )

  return new Response(body, { status })
}
