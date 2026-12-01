import { auth } from "@clerk/nextjs/server"
import { auth as triggerAuth } from "@trigger.dev/sdk"
import { ReactFlowProvider } from "@xyflow/react"
import { notFound } from "next/navigation"

import { updateWorkflowGraphAction } from "@/features/workflows/action"
import { WorkflowShell } from "@/features/workflows/components/workflow-shell"
import { getWorkflow, listRuns } from "@/features/workflows/data"
import { getWorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import { Room } from "@/features/workflows/components/room"
import { getLiveblocks } from "@/lib/liveblocks"

export default async function WorkflowPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const { orgId } = await auth()

  if (!orgId) {
    notFound()
  }

  // Both queries are scoped to the org, so they can run together.
  const [workflow, runs] = await Promise.all([
    getWorkflow(orgId, id),
    listRuns(orgId, id),
  ])

  if (!workflow) {
    notFound()
  }

  // Lets the browser follow this workflow's runs live (read-only). Not
  // awaited: minting it takes a network round trip, and the page can render
  // without it. Only minted after the org check above.
  // Wrapped in a native Promise: the SDK returns its own promise-like object,
  // which React can't stream to the browser.
  const runsToken = Promise.resolve(
    triggerAuth.createPublicToken({
      scopes: { read: { tags: [`workflow:${id}`] } },
      expirationTime: "12h",
    })
  )

  await getLiveblocks().getOrCreateRoom(id, {
    organizationId: orgId,
    defaultAccesses: [],
    groupsAccesses: {
      [orgId]: ["room:write"],
    },
  })

  // One React Flow store shared by the canvas and the right sidebar's palette.
  return (
    <ReactFlowProvider>
      <Room roomId={id}>
        <WorkflowShell
          workflowId={id}
          runsToken={runsToken}
          initialRuns={runs}
          initialGraph={getWorkflowGraph(workflow.graph)}
          saveGraph={updateWorkflowGraphAction}
        />
      </Room>
    </ReactFlowProvider>
  )
}
