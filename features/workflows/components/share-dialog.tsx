"use client"

import { useEffect, useId, useState, useTransition } from "react"
import { formatDistanceToNowStrict } from "date-fns"
import { Copy, ExternalLink, RefreshCw } from "lucide-react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  disableShareAction,
  enableShareAction,
  getShareAction,
  rotateShareAction,
  setShareRunAction,
} from "@/features/share/actions"
import type { ShareInfo } from "@/features/share/data"
import { type RunSummary, useRun } from "./run-context"

export type WorkflowDialogProps = {
  workflowId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

function runAge(run: RunSummary) {
  return formatDistanceToNowStrict(new Date(run.startedAt), { addSuffix: true })
}

function Share({ workflowId }: { workflowId: string }) {
  const { run: openRun, runs } = useRun()
  const switchId = useId()
  // undefined while loading; null while the link is off.
  const [share, setShare] = useState<ShareInfo | null>()
  const [replay, setReplay] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [confirmNewLink, setConfirmNewLink] = useState(false)
  const [isPending, startTransition] = useTransition()

  useEffect(() => {
    let cancelled = false
    getShareAction(workflowId)
      .then((result) => {
        if (cancelled) return
        if (result.ok) {
          setShare(result.share)
          setReplay(result.replay)
        } else setLoadError(result.message)
      })
      .catch(() => {
        if (!cancelled) setLoadError("Couldn't load the link. Try again.")
      })
    return () => {
      cancelled = true
    }
  }, [workflowId])

  // Runs a change to the link and shows the result, or says why it failed.
  const change = (
    action: () => Promise<
      { ok: true; share?: ShareInfo } | { ok: false; message: string }
    >,
    done?: string
  ) =>
    startTransition(async () => {
      try {
        const result = await action()
        if (!result.ok) {
          toast.error(result.message)
          return
        }
        setShare(result.share ?? null)
        if (done) toast.success(done)
      } catch {
        toast.error("That didn't work. Try again.")
      }
    })

  if (loadError) {
    return <p className="text-sm text-destructive">{loadError}</p>
  }
  if (share === undefined) {
    return (
      <div className="flex justify-center p-6">
        <Spinner />
      </div>
    )
  }

  const url = share ? `${window.location.origin}/share/${share.token}` : ""
  const copy = () =>
    navigator.clipboard.writeText(url).then(
      () => toast.success("Link copied"),
      () => toast.error("Unable to copy. Select the link and copy it.")
    )

  const pinnedRun = share?.runId
    ? runs.find((item) => item.id === share.runId)
    : undefined
  const canPinOpenRun = !!openRun && openRun.status !== "running"
  const openRunIsPinned = !!openRun && share?.runId === openRun.id

  return (
    <>
      <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={switchId}>Public link</Label>
          <p className="text-xs text-muted-foreground">
            {share
              ? "Anyone with the link can view this workflow. They can't change it."
              : "Off. Only people in your organization can see this workflow."}
          </p>
        </div>
        <Switch
          id={switchId}
          checked={!!share}
          disabled={isPending}
          onCheckedChange={(checked) =>
            change(
              () =>
                checked
                  ? enableShareAction(workflowId)
                  : disableShareAction(workflowId),
              checked
                ? "The public link is on"
                : "The public link is off. It no longer opens."
            )
          }
        />
      </div>

      {share && (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <Input
                readOnly
                value={url}
                aria-label="Public link"
                onFocus={(event) => event.currentTarget.select()}
                className="font-mono text-xs md:text-xs"
              />
              <Button variant="outline" onClick={copy} className="shrink-0">
                <Copy />
                Copy
              </Button>
              <Button
                asChild
                variant="outline"
                size="icon"
                className="shrink-0"
              >
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Open the public page"
                  title="Open the public page"
                >
                  <ExternalLink />
                </a>
              </Button>
            </div>
            <Button
              variant="link"
              size="sm"
              disabled={isPending}
              onClick={() => setConfirmNewLink(true)}
              className="h-auto self-start p-0 text-xs text-muted-foreground"
            >
              <RefreshCw />
              Create a new link
            </Button>
          </div>

          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">Run to show</p>
            <RadioGroup
              value={share.runId ? "pinned" : "latest"}
              disabled={isPending}
              onValueChange={(value) => {
                if (value === "latest") {
                  change(() => setShareRunAction(workflowId, null))
                } else if (openRun && canPinOpenRun) {
                  change(() => setShareRunAction(workflowId, openRun.id))
                }
              }}
            >
              <label className="flex items-start gap-2.5">
                <RadioGroupItem value="latest" className="mt-0.5" />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm">The latest finished run</span>
                  <span className="text-xs text-muted-foreground">
                    The page changes every time the workflow runs.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2.5">
                <RadioGroupItem
                  value="pinned"
                  disabled={!share.runId && !canPinOpenRun}
                  className="mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm">Always the same run</span>
                  <span className="text-xs text-muted-foreground">
                    {share.runId
                      ? openRunIsPinned
                        ? `Pinned to the run open in the console (${runAge(openRun)}).`
                        : `Pinned to ${pinnedRun ? `the run from ${runAge(pinnedRun)}` : "an earlier run"}.`
                      : !openRun
                        ? "Run the workflow first, then pin that run here."
                        : canPinOpenRun
                          ? `Pins the run open in the console (${runAge(openRun)}).`
                          : "The run open in the console is still going. Pin it once it has finished."}
                  </span>
                </span>
              </label>
            </RadioGroup>
            {share.runId && !openRunIsPinned && canPinOpenRun && openRun && (
              <Button
                variant="outline"
                size="sm"
                disabled={isPending}
                onClick={() =>
                  change(() => setShareRunAction(workflowId, openRun.id))
                }
                className="ml-6.5 self-start"
              >
                Pin the run open in the console instead
              </Button>
            )}
          </div>
        </>
      )}

      <div className="flex flex-col gap-1.5 rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">
          {share ? "What is public now" : "What becomes public"}
        </p>
        <ul className="list-disc space-y-1 pl-4">
          <li>
            The workflow&apos;s name, its steps and their settings: addresses,
            instructions, email text and so on.
          </li>
          <li>
            The chosen run&apos;s results: every step&apos;s output and
            screenshot
            {replay
              ? ", and the browser recording when the run has one."
              : ". The browser recording isn't included on your plan."}
          </li>
        </ul>
        <p>
          Fields marked as secret (webhook addresses, request headers) and saved
          logins are hidden. Anything else you typed into a step, and anything a
          step read from a page, is shown as it is.
        </p>
      </div>

      <AlertDialog open={confirmNewLink} onOpenChange={setConfirmNewLink}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Create a new link?</AlertDialogTitle>
            <AlertDialogDescription>
              The current link stops working straight away, wherever you have
              shared it. You&apos;ll get a new one to share instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                change(
                  () => rotateShareAction(workflowId),
                  "New link created. The old one no longer opens."
                )
              }
            >
              Create a new link
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// Opened from the workflow's "..." menu: turn the public, read-only link on
// or off and choose which run it shows.
export function ShareDialog({
  workflowId,
  open,
  onOpenChange,
}: WorkflowDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Share</DialogTitle>
          <DialogDescription>
            A public page that shows this workflow and one of its runs. Nobody
            needs an account to open it, and nobody can change anything.
          </DialogDescription>
        </DialogHeader>
        {open && <Share workflowId={workflowId} />}
      </DialogContent>
    </Dialog>
  )
}
