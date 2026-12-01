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

  const workflow = await getWorkflow(orgId, id)

  if (!workflow) {
    notFound()
  }

  const [, runs, runsToken] = await Promise.all([
    getLiveblocks().getOrCreateRoom(id, {
      organizationId: orgId,
      defaultAccesses: [],
      groupsAccesses: {
        [orgId]: ["room:write"],
      },
    }),
    listRuns(orgId, id),
    // Lets the browser follow this workflow's runs live (read-only).
    triggerAuth.createPublicToken({
      scopes: { read: { tags: [`workflow:${id}`] } },
      expirationTime: "12h",
    }),
  ])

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
