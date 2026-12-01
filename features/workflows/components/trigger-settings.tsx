"use client"

import { useEffect, useState, useTransition } from "react"
import { type ReactFlowState, useStore } from "@xyflow/react"
import { Copy, RefreshCw, Webhook } from "lucide-react"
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
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { parseRunInputs } from "@/features/workflows/lib/run-inputs"
import { webhookCurl, webhookPath } from "@/features/workflows/lib/webhook"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import {
  getTriggerSettingsAction,
  turnOffWebhookAction,
  turnOnWebhookAction,
} from "@/features/workflows/trigger-actions"
import type { TriggerSettings as Settings } from "@/features/workflows/triggers"

// What was last loaded for each workflow, so coming back to the Start step
// shows the settings at once while they are fetched again.
const loaded = new Map<string, Settings>()

// Shown in the Editor when the Start step is selected: how the workflow is
// started besides the Run button (its webhook URL).
export function TriggerSettings({ workflowId }: { workflowId: string }) {
  const [settings, setSettings] = useState(() => loaded.get(workflowId))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    getTriggerSettingsAction(workflowId)
      .then((fresh) => {
        loaded.set(workflowId, fresh)
        if (!cancelled) setSettings(fresh)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [workflowId])

  const update = (next: Settings) => {
    loaded.set(workflowId, next)
    setSettings(next)
  }

  if (!settings) {
    return (
      <div className="flex flex-col gap-2 border-t border-dashed border-border pt-3">
        {failed ? (
          <p className="text-xs text-muted-foreground">
            The webhook settings couldn&apos;t be loaded. Reload the page to try
            again.
          </p>
        ) : (
          <>
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
          </>
        )}
      </div>
    )
  }

  return (
    <>
      <WebhookSection
        workflowId={workflowId}
        settings={settings}
        onChange={update}
      />
    </>
  )
}

type SectionProps = {
  workflowId: string
  settings: Settings
  onChange: (settings: Settings) => void
}

// A titled block with an on/off switch, matching the Editor's other blocks.
function SettingsSection({
  icon: Icon,
  title,
  description,
  checked,
  busy,
  onCheckedChange,
  children,
}: {
  icon: typeof Webhook
  title: string
  description: string
  checked: boolean
  busy: boolean
  onCheckedChange: (checked: boolean) => void
  children?: React.ReactNode
}) {
  const id = `trigger-${title.toLowerCase()}`
  return (
    <div className="flex flex-col gap-2 border-t border-dashed border-border pt-3">
      <div className="flex items-center gap-2">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <label htmlFor={id} className="flex-1 text-xs font-medium">
          {title}
        </label>
        {busy && <Spinner className="size-3.5" />}
        <Switch
          id={id}
          size="sm"
          checked={checked}
          disabled={busy}
          onCheckedChange={onCheckedChange}
        />
      </div>
      {checked ? (
        children
      ) : (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

// The Start step's inputs as they are on the canvas, for the example call.
function selectInputs(state: ReactFlowState) {
  const trigger = (state.nodes as StepNodeType[]).find(
    (node) => node.data.kind === "trigger"
  )
  return trigger?.data.values?.inputs ?? ""
}

function copyText(text: string, what: string) {
  return navigator.clipboard.writeText(text).then(
    () => toast.success(`${what} copied`),
    () => toast.error("Unable to copy")
  )
}

function WebhookSection({ workflowId, settings, onChange }: SectionProps) {
  const [isSaving, startSaving] = useTransition()
  // The change waiting for a yes: both make the current URL stop working.
  const [confirming, setConfirming] = useState<"off" | "regenerate">()
  const rawInputs = useStore(selectInputs)

  const token = settings.webhookToken
  // Only rendered in the browser, after the settings have loaded.
  const url = token ? `${window.location.origin}${webhookPath(token)}` : ""
  const curl = url ? webhookCurl(url, parseRunInputs(rawInputs)) : ""

  const change = (action: "on" | "off" | "regenerate") =>
    startSaving(async () => {
      try {
        onChange(
          action === "off"
            ? await turnOffWebhookAction(workflowId)
            : await turnOnWebhookAction(workflowId, action === "regenerate")
        )
        if (action === "regenerate") toast.success("The webhook has a new URL")
      } catch {
        toast.error("Unable to change the webhook")
      }
    })

  return (
    <SettingsSection
      icon={Webhook}
      title="Webhook"
      description="Start a run from another app by calling a secret URL."
      checked={!!token}
      busy={isSaving}
      onCheckedChange={(on) => (on ? change("on") : setConfirming("off"))}
    >
      <div className="flex items-center gap-1">
        <Input
          readOnly
          aria-label="Webhook URL"
          value={url}
          className="h-7 min-w-0 flex-1 font-mono text-xs md:text-xs"
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          className="shrink-0"
          aria-label="Copy the webhook URL"
          title="Copy the URL"
          onClick={() => copyText(url, "URL")}
        >
          <Copy />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Send a POST request to this URL to start a run. Anyone who has the URL
        can start one, so keep it secret.
      </p>
      <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-[0.6875rem] leading-relaxed break-all whitespace-pre-wrap">
        {curl}
      </pre>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="text-xs font-normal"
          onClick={() => copyText(curl, "Example")}
        >
          <Copy />
          Copy example
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-xs font-normal"
          disabled={isSaving}
          onClick={() => setConfirming("regenerate")}
        >
          <RefreshCw />
          Regenerate
        </Button>
      </div>

      <AlertDialog
        open={!!confirming}
        onOpenChange={(open) => !open && setConfirming(undefined)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming === "regenerate"
                ? "Give the webhook a new URL?"
                : "Turn the webhook off?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              The current URL will stop working right away, so anything that
              calls it has to be updated
              {confirming === "regenerate"
                ? " with the new one."
                : ". Turning it back on gives a new URL."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirming) change(confirming)
              }}
            >
              {confirming === "regenerate" ? "Regenerate" : "Turn off"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}
