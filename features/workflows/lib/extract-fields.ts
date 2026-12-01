// The fields of a typed Extract step, and the table they produce. Shared by
// the editor, the run task and the AI builder, so keep it free of imports.

export const EXTRACT_FIELD_TYPES = ["text", "number", "boolean", "url"] as const

export type ExtractFieldType = (typeof EXTRACT_FIELD_TYPES)[number]

export type ExtractField = { name: string; type: ExtractFieldType }

export const EXTRACT_FIELD_TYPE_LABELS: Record<ExtractFieldType, string> = {
  text: "Text",
  number: "Number",
  boolean: "Yes / No",
  url: "Link",
}

export const MAX_EXTRACT_FIELDS = 12

function isFieldType(value: unknown): value is ExtractFieldType {
  return EXTRACT_FIELD_TYPES.includes(value as ExtractFieldType)
}

// Reads the Extract step's "fields" value (a JSON list). Anything that isn't a
// usable field is dropped, so a half-typed or hand-edited value never throws.
// Rows being typed in the editor (empty names) are kept when keepBlank is set.
export function parseExtractFields(
  raw: string | undefined,
  { keepBlank = false } = {}
): ExtractField[] {
  if (!raw?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const fields: ExtractField[] = []
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue
    const { name, type } = item as Record<string, unknown>
    if (typeof name !== "string") continue
    if (!keepBlank && !name.trim()) continue
    fields.push({
      name: keepBlank ? name : name.trim(),
      type: isFieldType(type) ? type : "text",
    })
  }
  return fields.slice(0, MAX_EXTRACT_FIELDS)
}

export function serializeExtractFields(fields: ExtractField[]) {
  return fields.length > 0 ? JSON.stringify(fields) : ""
}

// "Product name" → "product_name": the column's key in each extracted row.
export function fieldKey(name: string) {
  const key = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return /^\d/.test(key) ? `field_${key}` : key || "field"
}

// The fields with their row keys, without blanks or repeated names.
export function extractColumns(fields: ExtractField[]) {
  const seen = new Set<string>()
  const columns: (ExtractField & { key: string })[] = []
  for (const field of fields) {
    if (!field.name.trim()) continue
    const key = fieldKey(field.name)
    if (seen.has(key)) continue
    seen.add(key)
    columns.push({ ...field, name: field.name.trim(), key })
  }
  return columns
}

export type TableRow = Record<string, unknown>

// A list of objects, which Output shows as a table.
export function isTable(value: unknown): value is TableRow[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (row) => typeof row === "object" && row !== null && !Array.isArray(row)
    )
  )
}

function csvCell(value: unknown) {
  if (value === null || value === undefined) return ""
  let text = typeof value === "object" ? JSON.stringify(value) : String(value)
  // Spreadsheets run cells that start with these as formulas.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

// Rows as CSV, with a header row. Columns are every key in order of first use.
export function toCsv(rows: TableRow[]) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
  return [columns, ...rows.map((row) => columns.map((column) => row[column]))]
    .map((cells) => cells.map(csvCell).join(","))
    .join("\r\n")
}
