"use client"

import { useEffect, useRef, useState } from "react"
import { MonitorPlay } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

type ReplayPage = { pageId: string; startTimeMs: number; endTimeMs: number }

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg bg-black text-center text-sm text-white/70">
      {children}
    </div>
  )
}

function HlsVideo({ src }: { src: string }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  // The source the error belongs to, so switching tabs clears it.
  const [failed, setFailed] = useState<{ src: string; message: string }>()

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    // hls.js wherever Media Source Extensions exist; otherwise (iOS Safari)
    // the browser's native HLS. Some Chromium builds claim native HLS
    // support but can't play it, so native is only the fallback.
    let destroyed = false
    let destroy: (() => void) | undefined
    import("hls.js")
      .then(({ default: Hls }) => {
        if (destroyed) return
        if (!Hls.isSupported()) {
          if (video.canPlayType("application/vnd.apple.mpegurl")) {
            video.src = src
          } else {
            setFailed({
              src,
              message: "This browser can't play the recording.",
            })
          }
          return
        }
        const hls = new Hls()
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) {
            setFailed({ src, message: "The recording couldn't be loaded." })
          }
        })
        hls.loadSource(src)
        hls.attachMedia(video)
        destroy = () => hls.destroy()
      })
      .catch(() => {
        if (!destroyed) {
          setFailed({ src, message: "The recording couldn't be loaded." })
        }
      })

    return () => {
      destroyed = true
      destroy?.()
    }
  }, [src])

  if (failed?.src === src) return <Frame>{failed.message}</Frame>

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

function Player({ token }: { token: string }) {
  const [result, setResult] = useState<
    { pages: ReplayPage[] } | { error: string }
  >()
  const [pageIndex, setPageIndex] = useState(0)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/share/${token}/replay`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}))
        if (cancelled) return
        setResult(
          response.ok && Array.isArray(body.pages)
            ? { pages: body.pages }
            : { error: body.error ?? "The recording isn't available." }
        )
      })
      .catch(() => {
        if (!cancelled) {
          setResult({ error: "Couldn't load the recording. Try again." })
        }
      })
    return () => {
      cancelled = true
    }
  }, [token])

  if (!result) {
    return (
      <Frame>
        <Spinner />
      </Frame>
    )
  }
  if ("error" in result) return <Frame>{result.error}</Frame>
  if (result.pages.length === 0) {
    return <Frame>This run has no recording.</Frame>
  }

  const { pages } = result
  const page = pages[Math.min(pageIndex, pages.length - 1)]

  return (
    <div className="flex flex-col gap-2">
      <HlsVideo src={`/api/share/${token}/replay/${page.pageId}`} />
      {pages.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Browser tabs:</span>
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

// The shared run's session recording. Nothing is loaded until the visitor
// asks to watch it.
export function ShareReplay({ token }: { token: string }) {
  const [open, setOpen] = useState(false)

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          <MonitorPlay className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Session recording</p>
          <p className="text-xs text-muted-foreground">
            A video of everything the browser did in this run.
          </p>
        </div>
        <Button
          variant={open ? "outline" : "default"}
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide" : "Watch"}
        </Button>
      </div>
      {open && <Player token={token} />}
    </div>
  )
}
