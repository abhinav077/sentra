// What the Condition and Loop steps do with their fields: compare two values,
// and turn text into a list. No imports, so the editor, the run task and the
// unit tests can all load it. Problems with the fields are returned as
// `error` rather than thrown.

export const CONDITION_OPERATORS = [
  { value: "equals", label: "equals" },
  { value: "not-equals", label: "doesn't equal" },
  { value: "contains", label: "contains" },
  { value: "not-contains", label: "doesn't contain" },
  { value: "greater", label: "is greater than" },
  { value: "less", label: "is less than" },
  { value: "empty", label: "is empty" },
  { value: "not-empty", label: "is not empty" },
] as const

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number]["value"]

// Operators that look at the left value only.
export function needsRightValue(operator: string) {
  return operator !== "empty" && operator !== "not-empty"
}

// "$1,299.50" → 1299.5, "12%" → 12. NaN when the text isn't one number.
export function toNumber(text: string) {
  const cleaned = text
    .trim()
    .replace(/^[$€£¥₹]\s*/, "")
    .replace(/\s*[%$€£¥₹]$/, "")
    .replace(/(\d),(?=\d{3}(\D|$))/g, "$1")
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(cleaned)
    ? Number(cleaned)
    : NaN
}

// Nothing, or what an empty value turns into when it is written as text.
function isEmpty(text: string) {
  return ["", "null", "undefined", "[]", "{}", '""'].includes(text.trim())
}

function sameValue(left: string, right: string) {
  const a = toNumber(left)
  const b = toNumber(right)
  if (!Number.isNaN(a) && !Number.isNaN(b)) return a === b
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

// Compares two values the way the Condition step's operators describe. Text
// is compared without regard to case or surrounding spaces; values that are
// both numbers are compared as numbers.
export function evaluateCondition(
  left: string,
  operator: string,
  right: string
): { result: boolean } | { error: string } {
  const op = operator.trim() || "equals"
  switch (op) {
    case "equals":
      return { result: sameValue(left, right) }
    case "not-equals":
      return { result: !sameValue(left, right) }
    case "contains":
    case "not-contains": {
      const found = left.toLowerCase().includes(right.trim().toLowerCase())
      return { result: op === "contains" ? found : !found }
    }
    case "greater":
    case "less": {
      const a = toNumber(left)
      const b = toNumber(right)
      const label = op === "greater" ? "is greater than" : "is less than"
      for (const [side, text, value] of [
        ["left", left, a],
        ["right", right, b],
      ] as const) {
        if (Number.isNaN(value)) {
          return {
            error: `"${label}" compares numbers, but the ${side} value is ${
              text.trim() ? `"${text.trim().slice(0, 80)}"` : "empty"
            }`,
          }
        }
      }
      return { result: op === "greater" ? a > b : a < b }
    }
    case "empty":
      return { result: isEmpty(left) }
    case "not-empty":
      return { result: !isEmpty(left) }
    default:
      return { error: `"${op}" is not a comparison this step knows` }
  }
}

// The most passes one loop may make.
export const MAX_LOOP_PASSES = 100

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const listMarker = /^(?:[-*•]|\d+[.)])\s+/

// Turns a Loop step's "Items" text into a list. A JSON list is used as it
// is; a JSON object that holds exactly one list gives that list (an API's
// {"results": [...]}); anything else is read as one item per line.
export function parseLoopItems(text: string): unknown[] {
  const trimmed = text.trim()
  if (!trimmed) return []

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return parsed
      if (isPlainObject(parsed)) {
        const lists = Object.values(parsed).filter(Array.isArray)
        return lists.length === 1 ? lists[0] : [parsed]
      }
    } catch {
      // Not JSON after all: read it as lines.
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  // A written-out list ("1. First", "- First") loses its markers.
  return lines.every((line) => listMarker.test(line))
    ? lines.map((line) => line.replace(listMarker, ""))
    : lines
}

// Applies the Loop step's "Max items" (empty = the whole list) and the cap
// on passes.
export function limitLoopItems(
  items: unknown[],
  limit: string
): { items: unknown[] } | { error: string } {
  const text = limit.trim()
  if (text) {
    const max = Number(text)
    if (!Number.isInteger(max) || max < 1) {
      return { error: `Max items must be a whole number, not "${text}"` }
    }
    if (max > MAX_LOOP_PASSES) {
      return { error: `Max items can be at most ${MAX_LOOP_PASSES}` }
    }
    return { items: items.slice(0, max) }
  }
  if (items.length > MAX_LOOP_PASSES) {
    return {
      error: `The list has ${items.length} items, but a loop can go through at most ${MAX_LOOP_PASSES}. Set "Max items" to work through the first ones.`,
    }
  }
  return { items }
}

// What steps inside a loop can reference for the current pass: the item, its
// position (1 = the first) and, when the item is an object such as an Extract
// row, each of its fields by name.
export function loopItemOutputs(item: unknown, index: number) {
  const fields = isPlainObject(item)
    ? Object.fromEntries(
        Object.entries(item).filter(([key]) => /^[A-Za-z0-9_]+$/.test(key))
      )
    : {}
  return { ...fields, item, index }
}

// A few words that tell one item from the next in the console.
export function itemLabel(item: unknown, max = 60) {
  const text =
    typeof item === "string"
      ? item
      : isPlainObject(item)
        ? Object.values(item)
            .filter((value) => value !== null && typeof value !== "object")
            .slice(0, 3)
            .join(" · ")
        : JSON.stringify(item)
  const line = (text || JSON.stringify(item) || "").replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
