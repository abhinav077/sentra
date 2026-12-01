"use client"

import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"
import { Canvas } from "./canvas"
import { LogsPanel } from "./logs-panel"
import { RightSidebar } from "./right-sidebar"
import { RunProvider } from "./run-context"

type WorkflowShellProps = {
  workflowId: string
  initialGraph: WorkflowGraph
  saveGraph: (workflowId: string, graph: WorkflowGraph) => Promise<void>
}

export function WorkflowShell({
  workflowId,
  initialGraph,
  saveGraph,
}: WorkflowShellProps) {
  return (
    <RunProvider workflowId={workflowId}>
      <ResizablePanelGroup
        orientation="horizontal"
        className="size-full"
        data-workflow-id={workflowId}
      >
        <ResizablePanel minSize="30rem">
          <ResizablePanelGroup orientation="vertical">
            <Canvas
              initialGraph={initialGraph}
              saveGraph={saveGraph}
              workflowId={workflowId}
            />
            <ResizableHandle />
            <ResizablePanel defaultSize="12rem" minSize="6rem">
              <LogsPanel />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
        <ResizableHandle />
        <RightSidebar workflowId={workflowId} />
      </ResizablePanelGroup>
    </RunProvider>
  )
}
