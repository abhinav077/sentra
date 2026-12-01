import { cache } from "react"
import { WorkflowIcon } from "lucide-react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import Link from "next/link"
import { notFound } from "next/navigation"

import { ShareCanvas } from "@/features/share/components/share-canvas"
import { ShareRun } from "@/features/share/components/share-run"
import { ThemeToggle } from "@/features/share/components/theme-toggle"
import { getSharedWorkflow } from "@/features/share/data"
import { clientIp } from "@/features/share/lib"
import type { StepStatus } from "@/features/workflows/lib/execution"
import { rateLimit } from "@/lib/rate-limit"

type Props = { params: Promise<{ token: string }> }

// One lookup per request, shared by the page and its metadata. The visitor's
// request is counted first, so a flood of guesses doesn't reach the database.
const loadShare = cache(async (token: string) => {
  const limited = await rateLimit("share", clientIp(await headers()))
  if (!limited.ok) return { limited }
  return { shared: await getSharedWorkflow(token) }
})

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params
  const { shared } = await loadShare(token)

  return {
    title: shared ? `${shared.name} · Sentra` : "Sentra",
    description: shared
      ? "A browser automation built with Sentra: its steps and one of its runs."
      : undefined,
    // The link is for the people it was given to, not for search engines,
    // and the token must not travel to other sites in a Referer header.
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  }
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-md text-sm font-semibold tracking-tight"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <WorkflowIcon className="size-4" aria-hidden />
            </span>
            Sentra
          </Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-10 px-4 py-8 sm:px-6 sm:py-12">
        {children}
      </main>
      <footer className="border-t">
        <p className="mx-auto w-full max-w-5xl px-4 py-5 text-xs text-muted-foreground sm:px-6">
          Built with{" "}
          <Link
            href="/"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Sentra
          </Link>
          , a visual builder for AI browser automations. This page is a
          read-only copy.
        </p>
      </footer>
    </div>
  )
}

// A public, read-only view of a workflow and one of its runs. No sign-in: the
// token in the address is the only key, and everything shown was redacted on
// the server (features/share/lib.ts).
export default async function SharePage({ params }: Props) {
  const { token } = await params
  const { shared, limited } = await loadShare(token)

  if (limited) {
    return (
      <Shell>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <h1 className="text-lg font-semibold">Too many requests</h1>
          <p className="text-sm text-muted-foreground">
            Wait {limited.retryAfterSeconds} seconds, then reload the page.
          </p>
        </div>
      </Shell>
    )
  }

  // A wrong token and a link that was turned off look the same.
  if (!shared) notFound()

  const { name, graph, run } = shared
  const stepCount = graph.nodes.filter(
    (node) => node.data.kind !== "trigger"
  ).length
  const statuses: Record<string, StepStatus> = Object.fromEntries(
    Object.entries(run?.steps ?? {}).map(([id, step]) => [id, step.status])
  )

  return (
    <Shell>
      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Shared workflow
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-balance break-words sm:text-3xl">
          {name}
        </h1>
        <p className="text-sm text-muted-foreground">
          {stepCount} {stepCount === 1 ? "step" : "steps"} · Built with Sentra
        </p>
      </div>

      <section aria-labelledby="share-steps" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 id="share-steps" className="text-lg font-semibold tracking-tight">
            Steps
          </h2>
          <p className="text-xs text-muted-foreground">
            Drag to move around. Pinch or use the buttons to zoom.
          </p>
        </div>
        <ShareCanvas graph={graph} statuses={statuses} />
      </section>

      <section aria-label="Run">
        {run ? (
          <ShareRun token={token} graph={graph} run={run} />
        ) : (
          <div className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold tracking-tight">Run</h2>
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              This workflow hasn&apos;t finished a run yet.
            </p>
          </div>
        )}
      </section>
    </Shell>
  )
}
