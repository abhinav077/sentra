"use client"

import { useEffect, useState, useTransition } from "react"
import { TriangleAlert } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  NOTIFY_ON_LABELS,
  type NotificationSettingsView,
  type NotifyOn,
} from "@/features/workflows/lib/notifications"
import {
  getNotificationSettingsAction,
  saveNotificationSettingsAction,
} from "@/features/workflows/trigger-actions"

export type WorkflowDialogProps = {
  workflowId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Opened from the workflow's "..." menu: who to tell when a run ends.
export function NotificationsDialog({
  workflowId,
  open,
  onOpenChange,
}: WorkflowDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Notifications</DialogTitle>
          <DialogDescription>
            Get an email or a Slack message when a run of this workflow ends,
            however it was started.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted on open, so it always shows what is saved. */}
        {open && (
          <NotificationsLoader
            workflowId={workflowId}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function NotificationsLoader({
  workflowId,
  onDone,
}: {
  workflowId: string
  onDone: () => void
}) {
  const [settings, setSettings] = useState<NotificationSettingsView>()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    getNotificationSettingsAction(workflowId)
      .then((saved) => {
        if (!cancelled) setSettings(saved)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [workflowId])

  if (failed) {
    return (
      <p className="text-sm text-muted-foreground">
        The notification settings couldn&apos;t be loaded. Close this and try
        again.
      </p>
    )
  }
  if (!settings) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    )
  }
  return (
    <NotificationsForm
      workflowId={workflowId}
      saved={settings}
      onDone={onDone}
    />
  )
}

function NotificationsForm({
  workflowId,
  saved,
  onDone,
}: {
  workflowId: string
  saved: NotificationSettingsView
  onDone: () => void
}) {
  const [on, setOn] = useState<NotifyOn>(saved.on)
  const [email, setEmail] = useState(saved.email)
  // What happens to the saved Slack webhook: kept, replaced by `slackUrl`, or
  // removed. Without a saved one, the field is simply shown.
  const [slack, setSlack] = useState<"keep" | "replace" | "remove">(
    saved.slackWebhookHint ? "keep" : "replace"
  )
  const [slackUrl, setSlackUrl] = useState("")
  const [isSaving, startSaving] = useTransition()

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    startSaving(async () => {
      try {
        const result = await saveNotificationSettingsAction(workflowId, {
          on,
          email,
          slackWebhook:
            slack === "remove"
              ? null
              : slack === "replace" && slackUrl.trim()
                ? slackUrl.trim()
                : undefined,
        })
        if (!result.ok) {
          toast.error("Notifications weren't saved", {
            description: result.message,
          })
          return
        }
        toast.success(
          result.settings.on === "never"
            ? "Notifications are off"
            : "Notifications saved"
        )
        onDone()
      } catch {
        toast.error("Unable to save the notifications")
      }
    })
  }

  return (
    <form onSubmit={submit} className="contents">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label className="text-xs">Notify</Label>
          <RadioGroup
            value={on}
            onValueChange={(value) => setOn(value as NotifyOn)}
            className="gap-1.5"
          >
            {(Object.keys(NOTIFY_ON_LABELS) as NotifyOn[]).map((value) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={value} />
                {NOTIFY_ON_LABELS[value]}
              </label>
            ))}
          </RadioGroup>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notify-email" className="text-xs">
            Email
          </Label>
          <Input
            id="notify-email"
            value={email}
            placeholder="you@example.com, team@example.com"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setEmail(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Separate several addresses with commas.
          </p>
          {!saved.emailReady && (
            <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
              <TriangleAlert className="mt-0.5 size-3 shrink-0" />
              Email isn&apos;t set up on this server yet (RESEND_API_KEY is
              missing), so emails won&apos;t be sent until it is.
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notify-slack" className="text-xs">
            Slack
          </Label>
          {slack === "keep" ? (
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate rounded-lg border border-input bg-muted/50 px-2.5 py-1.5 font-mono text-xs">
                {saved.slackWebhookHint}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSlack("replace")}
              >
                Replace
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={() => setSlack("remove")}
              >
                Remove
              </Button>
            </div>
          ) : slack === "remove" ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="flex-1">
                The saved webhook will be removed when you save.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSlack("keep")}
              >
                Keep it
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Input
                id="notify-slack"
                value={slackUrl}
                placeholder="https://hooks.slack.com/services/…"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setSlackUrl(e.target.value)}
              />
              {saved.slackWebhookHint && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSlack("keep")
                    setSlackUrl("")
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {slack === "keep"
              ? "A webhook is saved. It is stored encrypted and never shown in full."
              : "Paste an incoming webhook URL from Slack. It is stored encrypted and never shown in full again."}
          </p>
        </div>
      </div>
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isSaving}
          onClick={onDone}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={isSaving}>
          {isSaving && <Spinner />}
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
