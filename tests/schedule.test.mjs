import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

import {
  SCHEDULE_TASK_ID,
  canonicalTimezone,
  describeSchedule,
  formatRunTime,
  formatTime,
  fromCron,
  isValidTimezone,
  nextRuns,
  parseCron,
  toCron,
  validateCron,
} from "../features/workflows/lib/schedule.ts"

const iso = (dates) => dates.map((date) => date.toISOString())

test("the editor's choices become cron expressions and back", () => {
  const cases = [
    [{ kind: "hourly", minute: 15 }, "15 * * * *"],
    [{ kind: "daily", hour: 9, minute: 0 }, "0 9 * * *"],
    [
      { kind: "weekly", days: [5, 1, 3], hour: 18, minute: 30 },
      "30 18 * * 1,3,5",
    ],
    [{ kind: "custom", cron: "  */15  9-17 * * 1-5 " }, "*/15 9-17 * * 1-5"],
  ]
  for (const [schedule, cron] of cases) assert.equal(toCron(schedule), cron)

  assert.deepEqual(fromCron("15 * * * *"), { kind: "hourly", minute: 15 })
  assert.deepEqual(fromCron("0 9 * * *"), { kind: "daily", hour: 9, minute: 0 })
  assert.deepEqual(fromCron("30 18 * * 1,3,5"), {
    kind: "weekly",
    days: [1, 3, 5],
    hour: 18,
    minute: 30,
  })
  // Ranges, names and 7 for Sunday are the same days.
  assert.deepEqual(fromCron("0 8 * * MON-FRI").days, [1, 2, 3, 4, 5])
  assert.deepEqual(fromCron("0 8 * * 6,7").days, [0, 6])

  // Anything else is shown as a custom expression.
  for (const cron of [
    "*/15 * * * *",
    "0 9 1 * *",
    "0 9,17 * * *",
    "0 * * * 1",
    "nonsense",
  ]) {
    assert.deepEqual(fromCron(cron), { kind: "custom", cron })
  }
})

test("cron expressions are read field by field", () => {
  const { cron } = parseCron("0,30 9-11 1,15 jan-mar SUN")
  assert.deepEqual(cron.minutes.values, [0, 30])
  assert.deepEqual(cron.hours.values, [9, 10, 11])
  assert.deepEqual(cron.daysOfMonth.values, [1, 15])
  assert.deepEqual(cron.months.values, [1, 2, 3])
  assert.deepEqual(cron.daysOfWeek.values, [0])
  assert.equal(cron.minutes.any, false)

  const steps = parseCron("*/20 2/8 * * *").cron
  assert.deepEqual(steps.minutes.values, [0, 20, 40])
  assert.deepEqual(steps.hours.values, [2, 10, 18])
  assert.equal(steps.daysOfMonth.any, true)

  for (const bad of [
    "",
    "0 9 * *",
    "0 9 * * * *",
    "60 9 * * *",
    "0 24 * * *",
    "0 9 0 * *",
    "0 9 * 13 *",
    "0 9 * * 8",
    "5-1 9 * * *",
    "*/0 9 * * *",
    "a 9 * * *",
    "0 9 L * *",
    "1,,2 9 * * *",
    "0 9 * * 1L",
  ]) {
    const result = parseCron(bad)
    assert.equal(result.ok, false, `"${bad}" should be rejected`)
    assert.ok(result.message.length > 10)
  }
  assert.match(parseCron("61 9 * * *").message, /"61" isn't a valid minute/)
  assert.match(parseCron("0 9 * *").message, /5 parts/)
})

test("a schedule can't run more often than every 5 minutes", () => {
  for (const ok of [
    "*/5 * * * *",
    "0 * * * *",
    "0,30 * * * *",
    "2,58 9 * * *",
    "0 9 * * 1-5",
    "0 0 29 2 *",
  ]) {
    assert.equal(validateCron(ok).ok, true, `"${ok}" should be allowed`)
  }
  for (const tooOften of [
    "* * * * *",
    "*/2 * * * *",
    "0,3 * * * *",
    "*/4 9 * * *",
    // :58 and :02 of the next hour are 4 minutes apart.
    "2,58 9,10 * * *",
    "2,58 * * * *",
  ]) {
    const result = validateCron(tooOften)
    assert.equal(result.ok, false, `"${tooOften}" should be refused`)
    assert.match(result.message, /every 5 minutes/)
  }
  assert.match(validateCron("0 0 31 2 *").message, /never run/)
  assert.match(validateCron("0 9 * *").message, /5 parts/)
})

test("schedules are described in plain English", () => {
  assert.equal(formatTime(0, 5), "12:05 AM")
  assert.equal(formatTime(12, 0), "12:00 PM")
  assert.equal(formatTime(18, 30), "6:30 PM")

  const cases = {
    "0 9 * * *": "Every day at 9:00 AM",
    "0 * * * *": "Every hour, on the hour",
    "5 * * * *": "Every hour at :05",
    "30 18 * * 1,3,5": "Every Monday, Wednesday and Friday at 6:30 PM",
    "0 8 * * 1-5": "Every weekday at 8:00 AM",
    "0 8 * * 0": "Every Sunday at 8:00 AM",
    "0 8 * * 0-6": "Every day at 8:00 AM",
    "*/15 * * * *": "Every 15 minutes",
    "10 */6 * * *": "Every 6 hours at :10",
    "0 7 1 * *": "On day 1 of every month at 7:00 AM",
    "0 9,17 * * 1-5": "On a custom schedule (0 9,17 * * 1-5)",
    nope: "Not a valid schedule",
  }
  for (const [cron, text] of Object.entries(cases)) {
    assert.equal(describeSchedule(cron), text)
  }
  assert.equal(
    describeSchedule("0 9 * * *", "Asia/Kolkata"),
    "Every day at 9:00 AM, Asia/Kolkata"
  )
})

test("next run times follow the timezone's clock", () => {
  // 9:00 in India is 03:30 UTC.
  const from = new Date("2026-12-01T10:00:00Z")
  assert.deepEqual(iso(nextRuns("0 9 * * *", "Asia/Kolkata", 3, from)), [
    "2026-12-02T03:30:00.000Z",
    "2026-12-03T03:30:00.000Z",
    "2026-12-04T03:30:00.000Z",
  ])
  // Later the same day when the time hasn't passed yet.
  assert.deepEqual(
    iso(nextRuns("0 9 * * *", "UTC", 1, new Date("2026-12-01T08:59:30Z"))),
    ["2026-12-01T09:00:00.000Z"]
  )
  // A run exactly at `from` has already started; the next one is returned.
  assert.deepEqual(
    iso(nextRuns("0 9 * * *", "UTC", 1, new Date("2026-12-01T09:00:00Z"))),
    ["2026-12-02T09:00:00.000Z"]
  )
  assert.deepEqual(iso(nextRuns("*/15 * * * *", "UTC", 3, from)), [
    "2026-12-01T10:15:00.000Z",
    "2026-12-01T10:30:00.000Z",
    "2026-12-01T10:45:00.000Z",
  ])
  // Tuesday Dec 1, 2026: the next Monday, Wednesday and Friday at 18:30.
  assert.deepEqual(iso(nextRuns("30 18 * * 1,3,5", "UTC", 3, from)), [
    "2026-12-02T18:30:00.000Z",
    "2026-12-04T18:30:00.000Z",
    "2026-12-07T18:30:00.000Z",
  ])
  // Day of month OR day of week when both are limited, as in cron.
  assert.deepEqual(iso(nextRuns("0 0 15 * 5", "UTC", 3, from)), [
    "2026-12-04T00:00:00.000Z",
    "2026-12-11T00:00:00.000Z",
    "2026-12-15T00:00:00.000Z",
  ])
  // The far side of the date line is already "tomorrow".
  assert.deepEqual(iso(nextRuns("0 0 * * *", "Pacific/Auckland", 1, from)), [
    "2026-12-01T11:00:00.000Z",
  ])
  assert.deepEqual(iso(nextRuns("0 0 29 2 *", "UTC", 2, from)), [
    "2028-02-29T00:00:00.000Z",
    "2032-02-29T00:00:00.000Z",
  ])

  assert.deepEqual(nextRuns("0 0 31 2 *", "UTC", 3, from), [])
  assert.deepEqual(nextRuns("bad", "UTC", 3, from), [])
  assert.deepEqual(nextRuns("0 9 * * *", "Mars/Olympus", 3, from), [])
})

test("daylight saving changes keep the local time", () => {
  // New York moves its clocks forward on March 14, 2027 (02:00 → 03:00).
  const runs = nextRuns(
    "0 9 * * *",
    "America/New_York",
    3,
    new Date("2027-03-12T20:00:00Z")
  )
  assert.deepEqual(iso(runs), [
    "2027-03-13T14:00:00.000Z",
    "2027-03-14T13:00:00.000Z",
    "2027-03-15T13:00:00.000Z",
  ])
  assert.equal(
    formatRunTime(runs[1], "America/New_York"),
    "Sun, Mar 14, 9:00 AM"
  )

  // 02:30 doesn't exist that night: the run lands an hour later, once.
  assert.deepEqual(
    iso(
      nextRuns(
        "30 2 * * *",
        "America/New_York",
        2,
        new Date("2027-03-13T12:00:00Z")
      )
    ),
    ["2027-03-14T07:30:00.000Z", "2027-03-15T06:30:00.000Z"]
  )
  // Hourly runs never repeat or go backwards across the change.
  const hourly = nextRuns(
    "0 * * * *",
    "Europe/Berlin",
    30,
    new Date("2027-03-27T20:00:00Z")
  ).map((date) => date.getTime())
  assert.ok(
    hourly.every((time, index) => index === 0 || time > hourly[index - 1])
  )
})

test("timezones are checked and given the name the runtime uses", () => {
  assert.equal(isValidTimezone("Asia/Kolkata"), true)
  assert.equal(isValidTimezone("UTC"), true)
  assert.equal(isValidTimezone("Mars/Olympus"), false)
  assert.equal(canonicalTimezone("Mars/Olympus"), undefined)
  assert.equal(canonicalTimezone("Etc/UTC"), "UTC")
  // The same instant either way, whatever name comes back.
  const from = new Date("2026-12-01T10:00:00Z")
  assert.deepEqual(
    nextRuns("0 9 * * *", canonicalTimezone("Asia/Kolkata"), 1, from),
    nextRuns("0 9 * * *", "Asia/Kolkata", 1, from)
  )
})

const read = (path) => readFile(new URL(path, import.meta.url), "utf8")

test("the scheduled task is the one schedules are attached to", async () => {
  const task = await read("../src/trigger/scheduled-workflow.ts")
  assert.match(
    task,
    new RegExp(`schedules\\.task\\(\\{[\\s\\S]*?id: "${SCHEDULE_TASK_ID}"`)
  )
  // A schedule whose workflow is gone or switched off removes itself.
  assert.match(
    task,
    /if \(!workflow \|\| !workflow\.scheduleEnabled\) \{[\s\S]*?removeTriggerSchedule\(fired\.scheduleId, api\)/
  )
  assert.match(
    task,
    /scheduleProblem\(workflow\.graph\)[\s\S]*?startWorkflowRun\(\{[\s\S]*?trigger: "schedule"/
  )
  // It has to load inside a Trigger.dev task: no Next.js imports.
  for (const file of [task, await read("../features/workflows/triggers.ts")]) {
    assert.doesNotMatch(file, /from "next\//)
    assert.doesNotMatch(file, /@clerk/)
  }
})

test("every trigger action checks the org, and deleting a workflow removes its schedule", async () => {
  const actions = await read("../features/workflows/trigger-actions.ts")
  assert.match(actions, /^"use server"/)
  const exported = actions.split(/\nexport async function /).slice(1)
  assert.ok(exported.length >= 4)
  for (const body of exported) {
    assert.match(body, /const orgId = await requireOrg\(\)/, body.slice(0, 40))
    // The org is passed on, so only its own workflows are touched.
    assert.match(body, /\(\s*orgId,/, body.slice(0, 40))
  }

  const workflowActions = await read("../features/workflows/action.ts")
  assert.match(
    workflowActions,
    /export async function deleteWorkflowAction\([\s\S]*?deleted\.triggerScheduleId[\s\S]*?removeTriggerSchedule\(scheduleId\)[\s\S]*?\n\}/
  )
})
