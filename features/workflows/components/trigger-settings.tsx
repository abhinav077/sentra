"use client"

import { useEffect, useMemo, useState, useTransition } from "react"
import { type ReactFlowState, useStore } from "@xyflow/react"
import { CalendarClock, Copy, RefreshCw, Webhook } from "lucide-react"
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
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { parseRunInputs } from "@/features/workflows/lib/run-inputs"
import {
  DEFAULT_SCHEDULE,
  describeSchedule,
  formatRunTime,
  fromCron,
  nextRuns,
  toCron,
  validateCron,
  type Schedule,
} from "@/features/workflows/lib/schedule"
import { webhookCurl, webhookPath } from "@/features/workflows/lib/webhook"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import {
  getTriggerSettingsAction,
  saveScheduleAction,
  turnOffWebhookAction,
  turnOnWebhookAction,
} from "@/features/workflows/trigger-actions"
import type { TriggerSettings as Settings } from "@/features/workflows/triggers"
import { cn } from "@/lib/utils"

// What was last loaded for each workflow, so coming back to the Start step
// shows the settings at once while they are fetched again.
const loaded = new Map<string, Settings>()

// Shown in the Editor when the Start step is selected: how the workflow is
// started besides the Run button (its schedule and its webhook URL).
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
            The schedule and webhook settings couldn&apos;t be loaded. Reload
            the page to try again.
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
      <ScheduleSection
        workflowId={workflowId}
        settings={settings}
        onChange={update}
      />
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
// Schedule
// ---------------------------------------------------------------------------

const KIND_LABELS: Record<Schedule["kind"], string> = {
  hourly: "Every hour",
  daily: "Every day",
  weekly: "Every week",
  custom: "Custom (cron)",
}

const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"]
const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
]

const pad = (value: number) => String(value).padStart(2, "0")

// The hour and minute of a schedule, for the time input. Custom and hourly
// schedules fall back to 9:00 when the kind is switched.
function timeOf(schedule: Schedule) {
  return "hour" in schedule
    ? { hour: schedule.hour, minute: schedule.minute }
    : { hour: 9, minute: 0 }
}

// The same schedule as another kind, keeping what carries over.
function switchKind(schedule: Schedule, kind: Schedule["kind"]): Schedule {
  const time = timeOf(schedule)
  switch (kind) {
    case "hourly":
      return { kind, minute: 0 }
    case "daily":
      return { kind, ...time }
    case "weekly":
      return { kind, days: [1, 2, 3, 4, 5], ...time }
    case "custom":
      return { kind, cron: toCron(schedule) }
  }
}

function browserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

function ScheduleSection({ workflowId, settings, onChange }: SectionProps) {
  const [schedule, setSchedule] = useState<Schedule>(() =>
    settings.scheduleCron ? fromCron(settings.scheduleCron) : DEFAULT_SCHEDULE
  )
  const [timezone, setTimezone] = useState(
    () => settings.scheduleTimezone ?? browserTimezone()
  )
  const [isSaving, startSaving] = useTransition()

  const timezones = useMemo(() => {
    const all = new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])
    // The saved one may go by a name this browser doesn't list.
    return all.has(timezone) ? [...all] : [timezone, ...all]
  }, [timezone])

  const enabled = settings.scheduleEnabled
  const cron = toCron(schedule)
  const check = validateCron(cron)
  const noDays = schedule.kind === "weekly" && schedule.days.length === 0
  const problem = noDays
    ? "Pick at least one day."
    : check.ok
      ? undefined
      : check.message
  const dirty =
    cron !== settings.scheduleCron || timezone !== settings.scheduleTimezone
  // Worked out when the schedule changes, not on every render.
  const upcoming = useMemo(
    () => (problem ? [] : nextRuns(cron, timezone, 3)),
    [cron, timezone, problem]
  )

  const save = (turnOn: boolean) =>
    startSaving(async () => {
      try {
        const result = await saveScheduleAction(workflowId, {
          enabled: turnOn,
          cron,
          timezone,
        })
        if (!result.ok) {
          toast.error(
            turnOn ? "The schedule wasn't saved" : "Unable to switch it off",
            { description: result.message }
          )
          return
        }
        onChange(result.settings)
        // The server may store the timezone under another name.
        if (result.settings.scheduleTimezone && turnOn) {
          setTimezone(result.settings.scheduleTimezone)
        }
        if (turnOn) {
          toast.success("Schedule saved", {
            description: describeSchedule(cron),
          })
        } else {
          toast.success("Schedule switched off")
        }
      } catch {
        toast.error("Unable to save the schedule")
      }
    })

  const time = timeOf(schedule)
  const setTime = (value: string) => {
    const [hour, minute] = value.split(":").map(Number)
    if (
      (schedule.kind !== "daily" && schedule.kind !== "weekly") ||
      !Number.isInteger(hour) ||
      !Number.isInteger(minute)
    ) {
      return
    }
    setSchedule({ ...schedule, hour, minute })
  }

  return (
    <SettingsSection
      icon={CalendarClock}
      title="Schedule"
      description="Run this workflow on its own: every hour, every day or on the days you pick."
      checked={enabled}
      busy={isSaving}
      onCheckedChange={(on) => {
        if (on && problem) toast.error(problem)
        else save(on)
      }}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <NativeSelect
            size="sm"
            aria-label="How often"
            className="min-w-0 flex-1 text-xs"
            value={schedule.kind}
            onChange={(e) =>
              setSchedule(
                switchKind(schedule, e.target.value as Schedule["kind"])
              )
            }
          >
            {Object.entries(KIND_LABELS).map(([kind, label]) => (
              <NativeSelectOption key={kind} value={kind}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {(schedule.kind === "daily" || schedule.kind === "weekly") && (
            <Input
              type="time"
              aria-label="Time"
              className="h-7 w-fit shrink-0 px-1.5 text-xs md:text-xs"
              value={`${pad(time.hour)}:${pad(time.minute)}`}
              onChange={(e) => setTime(e.target.value)}
            />
          )}
          {schedule.kind === "hourly" && (
            <NativeSelect
              size="sm"
              aria-label="Minutes past the hour"
              className="shrink-0 text-xs"
              value={schedule.minute}
              onChange={(e) =>
                setSchedule({ kind: "hourly", minute: Number(e.target.value) })
              }
            >
              {Array.from({ length: 12 }, (_, index) => index * 5)
                // A saved minute that isn't a multiple of 5 stays selectable.
                .concat(schedule.minute % 5 === 0 ? [] : [schedule.minute])
                .sort((a, b) => a - b)
                .map((minute) => (
                  <NativeSelectOption key={minute} value={minute}>
                    at :{pad(minute)}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          )}
        </div>

        {schedule.kind === "weekly" && (
          <div className="flex gap-1" role="group" aria-label="Days">
            {DAY_LETTERS.map((letter, day) => {
              const on = schedule.days.includes(day)
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  aria-label={DAY_NAMES[day]}
                  title={DAY_NAMES[day]}
                  onClick={() =>
                    setSchedule({
                      ...schedule,
                      days: on
                        ? schedule.days.filter((other) => other !== day)
                        : [...schedule.days, day].sort((a, b) => a - b),
                    })
                  }
                  className={cn(
                    "flex h-7 min-w-0 flex-1 items-center justify-center rounded-md border text-xs font-medium transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                    on
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  )}
                >
                  {letter}
                </button>
              )
            })}
          </div>
        )}

        {schedule.kind === "custom" && (
          <Input
            aria-label="Cron expression"
            aria-invalid={problem ? true : undefined}
            spellCheck={false}
            placeholder="0 9 * * 1-5"
            title="minute, hour, day of month, month, day of week"
            className="h-7 font-mono text-xs md:text-xs"
            value={schedule.cron}
            onChange={(e) =>
              setSchedule({ kind: "custom", cron: e.target.value })
            }
          />
        )}

        <NativeSelect
          size="sm"
          aria-label="Timezone"
          className="w-full text-xs"
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
        >
          {timezones.map((zone) => (
            <NativeSelectOption key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      {problem ? (
        <p className="text-xs text-destructive">{problem}</p>
      ) : (
        <div className="flex flex-col gap-0.5 text-xs">
          <p className="font-medium">
            {describeSchedule(cron, timezone.replaceAll("_", " "))}
          </p>
          {upcoming.length > 0 && (
            <p className="text-muted-foreground">
              Next:{" "}
              {upcoming.map((run) => formatRunTime(run, timezone)).join(" · ")}
            </p>
          )}
        </div>
      )}

      {dirty && (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            className="text-xs"
            disabled={isSaving || !!problem}
            onClick={() => save(true)}
          >
            Save changes
          </Button>
          <span className="text-xs text-muted-foreground">Not saved yet</span>
        </div>
      )}
    </SettingsSection>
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
