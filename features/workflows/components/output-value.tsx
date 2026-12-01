"use client"

import { numberedItems } from "@/features/workflows/lib/format-output"

// Renders a step's output for people, not as JSON: text keeps its line
// breaks, links are clickable, lists become bullet lists and lists of
// objects become tables.

function humanize(key: string) {
  const words = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function isUrl(value: string) {
  return /^https?:\/\/\S+$/.test(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function Scalar({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-muted-foreground italic">empty</span>
  }
  if (typeof value === "boolean") {
    return <span>{value ? "Yes" : "No"}</span>
  }
  if (typeof value === "string" && isUrl(value)) {
    return (
      <a
        href={value}
        target="_blank"
        rel="noreferrer"
        className="break-all text-primary underline-offset-2 hover:underline"
      >
        {value}
      </a>
    )
  }
  if (typeof value === "string") {
    const items = numberedItems(value)
    if (items) {
      return (
        <ol className="list-decimal space-y-1 pl-5">
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      )
    }
  }
  return (
    <span className="break-words whitespace-pre-wrap">{String(value)}</span>
  )
}

function Table({ rows }: { rows: Record<string, unknown>[] }) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-xs">
        <thead className="bg-muted/60 text-left text-muted-foreground">
          <tr>
            {columns.map((column) => (
              <th key={column} className="px-2 py-1.5 font-medium">
                {humanize(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t align-top">
              {columns.map((column) => (
                <td key={column} className="px-2 py-1.5">
                  <OutputValue value={row[column]} nested />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function OutputValue({
  value,
  nested = false,
}: {
  value: unknown
  nested?: boolean
}) {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-muted-foreground italic">none</span>
    }
    if (value.every(isPlainObject)) {
      return <Table rows={value} />
    }
    return (
      <ol className="list-decimal space-y-0.5 pl-5">
        {value.map((item, index) => (
          <li key={index}>
            <OutputValue value={item} nested />
          </li>
        ))}
      </ol>
    )
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) {
      return <span className="text-muted-foreground italic">empty</span>
    }
    return (
      <dl className={nested ? "space-y-1" : "space-y-3"}>
        {entries.map(([key, item]) => (
          <div key={key}>
            <dt className="text-xs font-medium text-muted-foreground">
              {humanize(key)}
            </dt>
            <dd className="mt-0.5">
              <OutputValue value={item} nested />
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  return <Scalar value={value} />
}
