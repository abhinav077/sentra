// A workflow's schedule: building a cron expression from the editor's simple
// choices, checking one typed by hand, describing it in plain English and
// working out when it runs next. Trigger.dev fires the schedule; this file
// only has to agree with it. Shared by the editor and the server, so keep it
// free of imports.

// The scheduled task every workflow's schedule is attached to
// (src/trigger/scheduled-workflow.ts).
export const SCHEDULE_TASK_ID = "scheduled-workflow"

// A schedule may not fire more often than this.
export const MIN_SCHEDULE_INTERVAL_MINUTES = 5

export const DEFAULT_SCHEDULE: Schedule = { kind: "daily", hour: 9, minute: 0 }

// How the editor offers a schedule. Days are 0 (Sunday) to 6 (Saturday).
export type Schedule =
  | { kind: "hourly"; minute: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; days: number[]; hour: number; minute: number }
  | { kind: "custom"; cron: string }

type CronField = {
  // The field is "*": every value.
  any: boolean
  // The values it allows, sorted.
  values: number[]
}

export type ParsedCron = {
  minutes: CronField
  hours: CronField
  daysOfMonth: CronField
  months: CronField
  daysOfWeek: CronField
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
]

// Three-letter names cron accepts in place of numbers ("MON", "jan").
const names = (list: string[], first: number) =>
  Object.fromEntries(
    list.map((name, index) => [name.slice(0, 3).toUpperCase(), index + first])
  )

const FIELDS = [
  { key: "minutes", label: "minute", min: 0, max: 59 },
  { key: "hours", label: "hour", min: 0, max: 23 },
  { key: "daysOfMonth", label: "day of the month", min: 1, max: 31 },
  { key: "months", label: "month", min: 1, max: 12, names: names(MONTHS, 1) },
  // 7 is Sunday too.
  {
    key: "daysOfWeek",
    label: "day of the week",
    min: 0,
    max: 7,
    names: names(DAYS, 0),
  },
] as const

type FieldSpec = {
  label: string
  min: number
  max: number
  names?: Record<string, number>
}

function parseField(text: string, spec: FieldSpec): CronField | string {
  const invalid = `"${text}" isn't a valid ${spec.label} (${spec.min}–${spec.max}).`
  const number = (part: string) => {
    const named = spec.names?.[part.toUpperCase()]
    if (named !== undefined) return named
    return /^\d+$/.test(part) ? Number(part) : NaN
  }

  const values = new Set<number>()
  for (const part of text.split(",")) {
    const [range, stepText, ...extra] = part.split("/")
    if (!range || extra.length > 0) return invalid
    const step = stepText === undefined ? 1 : number(stepText)
    if (!Number.isInteger(step) || step < 1) return invalid

    let from: number
    let to: number
    if (range === "*") {
      from = spec.min
      to = spec.max
    } else {
      const [fromText, toText, ...more] = range.split("-")
      if (more.length > 0) return invalid
      from = number(fromText)
      // "5/15" means from 5 to the end, every 15.
      to =
        toText !== undefined
          ? number(toText)
          : stepText !== undefined
            ? spec.max
            : from
    }
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < spec.min ||
      to > spec.max ||
      from > to
    ) {
      return invalid
    }
    for (let value = from; value <= to; value += step) values.add(value)
  }

  return {
    any: text === "*",
    values: [...values].sort((a, b) => a - b),
  }
}

export type CronCheck =
  { ok: true; cron: ParsedCron } | { ok: false; message: string }

// Reads a five-part cron expression: minute, hour, day of month, month, day
// of week. Lists (1,15), ranges (1-5), steps (*/15) and three-letter month
// and day names are understood; "L" and seconds are not.
export function parseCron(expression: string): CronCheck {
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5 || !parts[0]) {
    return {
      ok: false,
      message:
        "A schedule has 5 parts: minute, hour, day of month, month and day of week. For example, 0 9 * * 1-5.",
    }
  }

  const fields = {} as Record<(typeof FIELDS)[number]["key"], CronField>
  for (const [index, spec] of FIELDS.entries()) {
    const field = parseField(parts[index], spec)
    if (typeof field === "string") return { ok: false, message: field }
    fields[spec.key] = field
  }
  // Sunday can be written as 0 or 7.
  fields.daysOfWeek.values = [
    ...new Set(fields.daysOfWeek.values.map((day) => day % 7)),
  ].sort((a, b) => a - b)

  return { ok: true, cron: fields }
}

// The shortest time between two runs, in minutes. Looks at the minute field
// (and whether two allowed hours follow each other), which is where a
// schedule can get this frequent.
function shortestGapMinutes({ minutes, hours }: ParsedCron) {
  const list = minutes.values
  let gap = 60
  for (let index = 1; index < list.length; index += 1) {
    gap = Math.min(gap, list[index] - list[index - 1])
  }
  const backToBack = hours.values.some((hour) =>
    hours.values.includes((hour + 1) % 24)
  )
  if (backToBack && list.length > 0) {
    gap = Math.min(gap, 60 - list[list.length - 1] + list[0])
  }
  return gap
}

// Whether a schedule can be saved: it has to be readable, run at some point,
// and not run more often than every 5 minutes.
export function validateCron(expression: string): CronCheck {
  const parsed = parseCron(expression)
  if (!parsed.ok) return parsed
  if (shortestGapMinutes(parsed.cron) < MIN_SCHEDULE_INTERVAL_MINUTES) {
    return {
      ok: false,
      message: `A schedule can't run more often than every ${MIN_SCHEDULE_INTERVAL_MINUTES} minutes.`,
    }
  }
  if (nextRuns(expression, "UTC", 1).length === 0) {
    return { ok: false, message: "This schedule would never run." }
  }
  return parsed
}

// The cron expression for one of the editor's choices.
export function toCron(schedule: Schedule): string {
  switch (schedule.kind) {
    case "hourly":
      return `${schedule.minute} * * * *`
    case "daily":
      return `${schedule.minute} ${schedule.hour} * * *`
    case "weekly": {
      const days = [...new Set(schedule.days)].sort((a, b) => a - b)
      return `${schedule.minute} ${schedule.hour} * * ${days.join(",") || "*"}`
    }
    case "custom":
      return schedule.cron.trim().replace(/\s+/g, " ")
  }
}

const single = (field: CronField) =>
  !field.any && field.values.length === 1 ? field.values[0] : undefined

// The editor's choice a cron expression stands for, or "custom" when it is
// none of the simple ones.
export function fromCron(expression: string): Schedule {
  const custom: Schedule = { kind: "custom", cron: expression.trim() }
  const parsed = parseCron(expression)
  if (!parsed.ok) return custom

  const { minutes, hours, daysOfMonth, months, daysOfWeek } = parsed.cron
  const minute = single(minutes)
  if (minute === undefined || !daysOfMonth.any || !months.any) return custom

  if (hours.any) {
    return daysOfWeek.any ? { kind: "hourly", minute } : custom
  }
  const hour = single(hours)
  if (hour === undefined) return custom
  return daysOfWeek.any
    ? { kind: "daily", hour, minute }
    : { kind: "weekly", days: daysOfWeek.values, hour, minute }
}

// "9:00 AM"
export function formatTime(hour: number, minute: number) {
  const suffix = hour < 12 ? "AM" : "PM"
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${suffix}`
}

// "Monday, Wednesday and Friday"
function listWords(words: string[]) {
  return words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
    : (words[0] ?? "")
}

// The step of a "*/n" style field, when its values are evenly spaced from the
// start of the range.
function everyNth(field: CronField, size: number) {
  if (field.any || field.values.length < 2 || field.values[0] !== 0) {
    return undefined
  }
  const step = field.values[1]
  const expected = Math.ceil(size / step)
  return field.values.length === expected &&
    field.values.every((value, index) => value === index * step)
    ? step
    : undefined
}

// A schedule in plain English: "Every day at 9:00 AM, Asia/Kolkata".
export function describeSchedule(expression: string, timezone?: string) {
  const zone = timezone ? `, ${timezone}` : ""
  const schedule = fromCron(expression)
  switch (schedule.kind) {
    case "hourly":
      return schedule.minute === 0
        ? `Every hour, on the hour${zone}`
        : `Every hour at :${String(schedule.minute).padStart(2, "0")}${zone}`
    case "daily":
      return `Every day at ${formatTime(schedule.hour, schedule.minute)}${zone}`
    case "weekly": {
      const days = schedule.days
      const which =
        days.length === 7
          ? "day"
          : days.join() === "1,2,3,4,5"
            ? "weekday"
            : listWords(days.map((day) => DAYS[day]))
      return `Every ${which} at ${formatTime(schedule.hour, schedule.minute)}${zone}`
    }
  }

  const parsed = parseCron(expression)
  if (!parsed.ok) return "Not a valid schedule"
  const { minutes, hours, daysOfMonth, months, daysOfWeek } = parsed.cron
  const everyDay = daysOfMonth.any && months.any && daysOfWeek.any

  const minuteStep = everyNth(minutes, 60)
  if (minuteStep && hours.any && everyDay) {
    return `Every ${minuteStep} minutes${zone}`
  }
  const minute = single(minutes)
  const hourStep = everyNth(hours, 24)
  if (minute !== undefined && hourStep && everyDay) {
    return `Every ${hourStep} hours at :${String(minute).padStart(2, "0")}${zone}`
  }
  const hour = single(hours)
  const day = single(daysOfMonth)
  if (
    minute !== undefined &&
    hour !== undefined &&
    day !== undefined &&
    months.any &&
    daysOfWeek.any
  ) {
    return `On day ${day} of every month at ${formatTime(hour, minute)}${zone}`
  }
  return `On a custom schedule (${toCron({ kind: "custom", cron: expression })})${zone}`
}

type WallTime = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()

// The date and time a clock in the timezone shows at an instant.
function wallTime(instant: number, timezone: string): WallTime {
  let formatter = formatters.get(timezone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    })
    formatters.set(timezone, formatter)
  }
  const parts: Record<string, number> = {}
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value)
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
  }
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// How far the timezone's clock is ahead of UTC at an instant.
function offset(instant: number, timezone: string) {
  const wall = wallTime(instant, timezone)
  return (
    Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) -
    Math.floor(instant / MINUTE) * MINUTE
  )
}

// The instant a clock in the timezone shows the given date and time. Around
// a daylight-saving change, a time that is skipped lands an hour later.
function instantOf(wall: WallTime, timezone: string) {
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute
  )
  const guess = asUtc - offset(asUtc, timezone)
  const instant = asUtc - offset(guess, timezone)
  const shown = wallTime(instant, timezone)
  return shown.hour === wall.hour && shown.minute === wall.minute
    ? instant
    : Math.max(instant, guess)
}

export function isValidTimezone(timezone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

// The name the runtime uses for a timezone ("Asia/Kolkata" and
// "Asia/Calcutta" are the same place), or undefined when it isn't one.
// Trigger.dev only accepts these names.
export function canonicalTimezone(timezone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
    }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

// How far ahead to look for a run: far enough for "February 29".
const SEARCH_DAYS = 366 * 8

// The next times a schedule runs after `from`, soonest first. Empty when the
// expression or the timezone isn't valid, or the schedule never runs.
export function nextRuns(
  expression: string,
  timezone: string,
  count = 3,
  from: Date = new Date()
): Date[] {
  const parsed = parseCron(expression)
  if (!parsed.ok || !isValidTimezone(timezone) || count < 1) return []
  const { minutes, hours, daysOfMonth, months, daysOfWeek } = parsed.cron

  // Runs are on the minute, strictly after `from`.
  const start = (Math.floor(from.getTime() / MINUTE) + 1) * MINUTE
  const today = wallTime(start, timezone)
  const firstDay = Date.UTC(today.year, today.month - 1, today.day)

  const runs: Date[] = []
  for (let index = 0; index < SEARCH_DAYS; index += 1) {
    const date = new Date(firstDay + index * DAY)
    const month = date.getUTCMonth() + 1
    const day = date.getUTCDate()
    if (!months.values.includes(month)) continue

    // As in cron: when both the day of the month and the day of the week
    // are limited, either one matching is enough.
    const dayOfMonth = daysOfMonth.values.includes(day)
    const dayOfWeek = daysOfWeek.values.includes(date.getUTCDay())
    const matches =
      daysOfMonth.any || daysOfWeek.any
        ? dayOfMonth && dayOfWeek
        : dayOfMonth || dayOfWeek
    if (!matches) continue

    for (const hour of hours.values) {
      for (const minute of minutes.values) {
        const instant = instantOf(
          { year: date.getUTCFullYear(), month, day, hour, minute },
          timezone
        )
        const last = runs[runs.length - 1]?.getTime() ?? start - 1
        if (instant <= last) continue
        runs.push(new Date(instant))
        if (runs.length === count) return runs
      }
    }
  }
  return runs
}

// "Tue, Dec 2, 9:00 AM": a run time as a clock in the timezone shows it.
export function formatRunTime(date: Date, timezone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date)
}
