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
import { RunProvider, type RunSummary } from "./run-context"

type WorkflowShellProps = {
  workflowId: string
  runsToken: Promise<string>
  initialRuns: RunSummary[]
  initialGraph: WorkflowGraph
  saveGraph: (workflowId: string, graph: WorkflowGraph) => Promise<void>
}

export function WorkflowShell({
  workflowId,
  runsToken,
  initialRuns,
  initialGraph,
  saveGraph,
}: WorkflowShellProps) {
  return (
    <RunProvider
      workflowId={workflowId}
      accessToken={runsToken}
      initialRuns={initialRuns}
    >
      <div className="flex size-full min-h-0 flex-col">
        <p className="border-b bg-muted px-3 py-2 pl-16 text-xs text-muted-foreground md:hidden">
          The workflow editor works best on a larger screen.
        </p>
        <ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1"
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
      </div>
    </RunProvider>
  )
}
