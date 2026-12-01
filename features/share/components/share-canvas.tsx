"use client"

import dynamic from "next/dynamic"

import { Spinner } from "@/components/ui/spinner"
import type { PublicGraph } from "@/features/share/lib"
import type { StepStatus } from "@/features/workflows/lib/execution"

// React Flow measures the page, so it only renders in the browser.
const ShareFlow = dynamic(
  () => import("./share-flow").then((module) => module.ShareFlow),
  {
    ssr: false,
    loading: () => (
      <div className="flex size-full items-center justify-center">
        <Spinner className="text-muted-foreground" />
      </div>
    ),
  }
)

export function ShareCanvas({
  graph,
  statuses,
}: {
  graph: PublicGraph
  statuses: Record<string, StepStatus>
}) {
  return (
    <div className="h-72 overflow-hidden rounded-xl border bg-background sm:h-96">
      {/* The same steps for screen readers, which can't read the canvas. */}
      <ol className="sr-only">
        {graph.nodes.map((node) => (
          <li key={node.id}>{node.data.title}</li>
        ))}
      </ol>
      <ShareFlow graph={graph} statuses={statuses} />
    </div>
  )
}
