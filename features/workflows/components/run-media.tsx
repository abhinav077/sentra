"use client"

import { useEffect, useRef, useState } from "react"
import { Lock, MonitorPlay, Radio } from "lucide-react"
import Link from "next/link"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useProPlan } from "@/hooks/use-pro-plan"
import type { RunSummary } from "./run-context"

// "Watch live" while a Browserbase run is in progress, "Replay" once it has
// finished. Local Chrome runs have neither. Replay is part of the Pro plan
// (the server checks it too); the live view is on every plan.
export function RunMediaButton({ run }: { run: RunSummary }) {
  const { isPro, isLoaded } = useProPlan()
  const browser = run.state?.browser
  if (browser?.provider !== "browserbase" || !browser.sessionId) return null

  const live = run.status === "running"
  const locked = !live && isLoaded && !isPro

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="xs" variant="outline" className="h-6 gap-1 text-xs">
          {live ? (
            <Radio className="size-3 text-red-500" />
          ) : locked ? (
            <Lock className="size-3" />
          ) : (
            <MonitorPlay className="size-3" />
          )}
          {live ? "Watch live" : "Replay"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[min(64rem,calc(100vw-2rem))] sm:max-w-[min(64rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>{live ? "Live browser" : "Session replay"}</DialogTitle>
          <DialogDescription>
            {live
              ? "What the browser is doing right now. This view is read-only."
              : "A recording of everything the browser did in this run."}
          </DialogDescription>
        </DialogHeader>
        {live ? (
          <LiveView runId={run.id} />
        ) : locked ? (
          <ReplayLocked />
        ) : (
          <Replay runId={run.id} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-md border bg-black text-sm text-white/70">
      {children}
    </div>
  )
}

// What a free org sees in place of the player.
function ReplayLocked() {
  return (
    <Frame>
      <div className="flex max-w-sm flex-col items-center gap-3 p-6 text-center">
        <Lock className="size-5" />
        <p className="font-medium text-white">Replay is on the Pro plan</p>
        <p>
          Upgrade to watch a recording of everything the browser did in a run.
          The live view and screenshots stay free.
        </p>
        <Button asChild size="sm" variant="secondary">
          <Link href="/billing">Upgrade to Pro</Link>
        </Button>
      </div>
    </Frame>
  )
}

function useJson<T>(url: string) {
  const [state, setState] = useState<
    | { data: T; error?: undefined }
    // `upgrade` is set when the org's plan doesn't include what was asked for.
    | { data?: undefined; error: string; upgrade?: boolean }
  >()

  useEffect(() => {
    let cancelled = false
    fetch(url, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}))
        if (cancelled) return
        if (!response.ok) {
          setState({
            error: body.error ?? "Not available for this run.",
            upgrade: body.upgrade === true,
          })
        } else {
          setState({ data: body as T })
        }
      })
      .catch(() => {
        if (!cancelled) setState({ error: "Couldn't load it. Try again." })
      })
    return () => {
      cancelled = true
    }
  }, [url])

  return state
}

function LiveView({ runId }: { runId: string }) {
  const result = useJson<{ url: string }>(`/api/runs/${runId}/live`)

  if (!result) {
    return (
      <Frame>
        <Spinner />
      </Frame>
    )
  }
  if (result.error !== undefined) {
    return <Frame>{result.error}</Frame>
  }

  return (
    <Frame>
      <iframe
        src={result.data.url}
        title="Live browser"
        sandbox="allow-same-origin allow-scripts"
        allow="clipboard-read; clipboard-write"
        // Watching only: clicks would interfere with the run.
        className="pointer-events-none size-full"
      />
    </Frame>
  )
}

type ReplayPage = { pageId: string; startTimeMs: number; endTimeMs: number }

function Replay({ runId }: { runId: string }) {
  const result = useJson<{ pages: ReplayPage[] }>(`/api/runs/${runId}/replay`)
  const [pageIndex, setPageIndex] = useState(0)

  if (!result) {
    return (
      <Frame>
        <Spinner />
      </Frame>
    )
  }
  // The server's answer wins if the plan changed since the page loaded.
  if (result.error !== undefined && result.upgrade) return <ReplayLocked />
  if (result.error !== undefined || result.data.pages.length === 0) {
    return <Frame>{result.error ?? "This run has no recording."}</Frame>
  }

  const { pages } = result.data
  const page = pages[Math.min(pageIndex, pages.length - 1)]

  return (
    <div className="flex flex-col gap-2">
      <HlsVideo src={`/api/runs/${runId}/replay/${page.pageId}`} />
      {pages.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Tabs:</span>
          {pages.map((item, index) => (
            <Button
              key={item.pageId}
              size="xs"
              variant={item.pageId === page.pageId ? "secondary" : "ghost"}
              onClick={() => setPageIndex(index)}
            >
              {index + 1}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

function HlsVideo({ src }: { src: string }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState<string>()

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    setError(undefined)

    // hls.js wherever Media Source Extensions exist; otherwise (iOS Safari)
    // the browser's native HLS. Some Chromium builds claim native HLS
    // support ("maybe") but can't play it, so native is only the fallback.
    let destroyed = false
    let destroy: (() => void) | undefined
    import("hls.js").then(({ default: Hls }) => {
      if (destroyed) return
      if (!Hls.isSupported()) {
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = src
        } else {
          setError("This browser can't play the recording.")
        }
        return
      }
      const hls = new Hls()
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setError("The recording couldn't be loaded.")
      })
      hls.loadSource(src)
      hls.attachMedia(video)
      destroy = () => hls.destroy()
    })

    return () => {
      destroyed = true
      destroy?.()
    }
  }, [src])

  if (error) return <Frame>{error}</Frame>

  return (
    <Frame>
      <video
        ref={videoRef}
        controls
        autoPlay
        muted
        playsInline
        className="size-full"
      />
    </Frame>
  )
}
