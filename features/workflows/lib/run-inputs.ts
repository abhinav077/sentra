// The inputs a workflow asks for when it starts ("search_term", "city"…).
// They are defined on the Start step, filled in by the Run dialog, a webhook
// call or a schedule, and used by later steps as {{Start.<name>}}. Shared by
// the editor, the server and the run tasks, so keep it free of imports.

export type RunInput = {
  // What steps reference: {{Start.<name>}}.
  name: string
  // Used when a run doesn't give a value.
  defaultValue: string
  // A run can't start without a value (its own or the default).
  required: boolean
}

// The values of one run, by input name.
type RunInputValues = Record<string, string>

export const MAX_RUN_INPUTS = 10
export const MAX_INPUT_NAME_LENGTH = 40
export const MAX_INPUT_VALUE_LENGTH = 2000

// A reference's key has to match this (see referencePattern in execution.ts).
const INPUT_NAME = /^[A-Za-z0-9_]+$/

// Outputs the Start step always has; an input can't take their place.
const RESERVED_NAMES = ["startedAt"]

// "Search term" → "Search_term": what the editor keeps of a typed name.
export function cleanInputName(text: string) {
  return text
    .replace(/[\s-]+/g, "_")
    .replace(/[^A-Za-z0-9_]/g, "")
    .slice(0, MAX_INPUT_NAME_LENGTH)
}

// Why a name can't be used, in a few words for the editor. `others` are the
// names on the rows before it.
export function inputNameProblem(name: string, others: string[] = []) {
  if (!name) return undefined
  if (!INPUT_NAME.test(name)) return "Use letters, numbers and _ only."
  if (RESERVED_NAMES.includes(name)) {
    return `"${name}" is already an output of the Start step.`
  }
  if (others.includes(name)) return "This name is already used."
  return undefined
}

// Reads the Start step's "inputs" value (a JSON list). Anything that isn't a
// usable input is dropped, so a half-typed or hand-edited value never throws.
// Rows being typed in the editor are kept as they are when keepBlank is set.
export function parseRunInputs(
  raw: string | undefined,
  { keepBlank = false } = {}
): RunInput[] {
  if (!raw?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const inputs: RunInput[] = []
  const names: string[] = []
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue
    const { name, defaultValue, required } = item as Record<string, unknown>
    if (typeof name !== "string") continue
    const input: RunInput = {
      name,
      defaultValue:
        typeof defaultValue === "string"
          ? defaultValue.slice(0, MAX_INPUT_VALUE_LENGTH)
          : "",
      required: required === true,
    }
    if (!keepBlank) {
      if (!name || inputNameProblem(name, names)) continue
      names.push(name)
    }
    inputs.push(input)
  }
  return inputs.slice(0, MAX_RUN_INPUTS)
}

export function serializeRunInputs(inputs: RunInput[]) {
  return inputs.length > 0 ? JSON.stringify(inputs) : ""
}

// The inputs as outputs of the Start step, for the Connections chips and the
// reference checks.
export function runInputOutputs(raw: string | undefined) {
  return parseRunInputs(raw).map((input) => ({
    key: input.name,
    label: input.name,
  }))
}

type GraphLike = {
  nodes: { data: { kind: string; values?: Record<string, string> } }[]
}

// The inputs the workflow's Start step defines.
export function findRunInputs(graph: GraphLike): RunInput[] {
  const trigger = graph.nodes.find((node) => node.data.kind === "trigger")
  return parseRunInputs(trigger?.data.values?.inputs)
}

export type ResolvedRunInputs =
  | { ok: true; inputs: RunInputValues }
  // `message` is shown to the user (or returned by the webhook) as is.
  // `problems` has one line per input, by name, for the Run dialog.
  | { ok: false; message: string; problems: Record<string, string> }

function asText(value: unknown) {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  return JSON.stringify(value)
}

// The values a run starts with: what was given for each defined input, or its
// default when nothing was given (a blank value is kept: it is how a default
// is cleared). Names the workflow doesn't define are dropped; a required
// input without a value, or a value that is too long, stops the run.
export function resolveRunInputs(
  defined: RunInput[],
  given: unknown
): ResolvedRunInputs {
  const values =
    typeof given === "object" && given !== null && !Array.isArray(given)
      ? (given as Record<string, unknown>)
      : {}

  const inputs: RunInputValues = {}
  const problems: Record<string, string> = {}
  for (const input of defined) {
    const own = Object.hasOwn(values, input.name)
      ? values[input.name]
      : undefined
    const value =
      own === undefined || own === null ? input.defaultValue : asText(own)
    if (input.required && !value.trim()) {
      problems[input.name] = "This input is required."
    } else if (value.length > MAX_INPUT_VALUE_LENGTH) {
      problems[input.name] =
        `Keep this under ${MAX_INPUT_VALUE_LENGTH} characters.`
    } else {
      inputs[input.name] = value
    }
  }

  const names = Object.keys(problems)
  if (names.length === 0) return { ok: true, inputs }

  const missing = names.filter((name) => problems[name].includes("required"))
  const tooLong = names.filter((name) => !missing.includes(name))
  const list = (items: string[]) => items.map((name) => `"${name}"`).join(", ")
  const message = [
    missing.length > 0
      ? `This workflow needs a value for ${list(missing)}.`
      : "",
    tooLong.length > 0
      ? `The value for ${list(tooLong)} is longer than ${MAX_INPUT_VALUE_LENGTH} characters.`
      : "",
  ]
    .filter(Boolean)
    .join(" ")
  return { ok: false, message, problems }
}

// The one check every way of starting a run goes through (the Run button, a
// webhook call and a schedule).
export function inputsForRun(graph: GraphLike, given?: unknown) {
  return resolveRunInputs(findRunInputs(graph), given)
}
