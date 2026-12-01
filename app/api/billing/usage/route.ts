import { auth } from "@clerk/nextjs/server"

import { getOrgUsage } from "@/features/billing/server"

// The active org's plan and today's runs, for the sidebar meter and
// useProPlan. The plan comes from the same function the run check uses.
export async function GET() {
  const { orgId } = await auth()
  if (!orgId) {
    return Response.json({ error: "No active organization." }, { status: 401 })
  }

  try {
    return Response.json(
      { orgId, usage: await getOrgUsage(orgId) },
      { headers: { "Cache-Control": "private, no-store" } }
    )
  } catch (error) {
    console.error("Could not load the org's usage", error)
    return Response.json(
      { error: "Usage isn't available right now." },
      { status: 503 }
    )
  }
}
