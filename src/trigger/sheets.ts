// The Google Sheets step: appends rows to a spreadsheet as a Google service
// account (the user shares the sheet with the account's email). The account's
// JSON key comes from GOOGLE_SERVICE_ACCOUNT_JSON; we sign a short-lived JWT
// with it, swap that for an access token and call the Sheets REST API. No
// Trigger.dev imports, so the unit tests can load this file; `fetch` can be
// swapped for theirs.

import { createSign } from "node:crypto"

import { StepInputError } from "./retry.ts"

type Fetch = typeof fetch

export type ServiceAccount = {
  client_email: string
  private_key: string
  token_uri: string
}

const TOKEN_URI = "https://oauth2.googleapis.com/token"
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets"
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets"

// Reads the service account key: the JSON file Google Cloud gives you, as it
// is or base64-encoded (handy where an env variable can't hold quotes).
export function parseServiceAccount(raw: string | undefined): ServiceAccount {
  const value = raw?.trim()
  if (!value) {
    throw new StepInputError(
      "GOOGLE_SERVICE_ACCOUNT_JSON is not configured. Set it to a Google service account's JSON key, then share the spreadsheet with that account's email."
    )
  }
  let parsed: Partial<ServiceAccount>
  try {
    parsed = JSON.parse(
      value.startsWith("{")
        ? value
        : Buffer.from(value, "base64").toString("utf8")
    )
  } catch {
    throw new StepInputError(
      "GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the whole key file Google Cloud gave you."
    )
  }
  if (
    typeof parsed?.client_email !== "string" ||
    typeof parsed?.private_key !== "string"
  ) {
    throw new StepInputError(
      "GOOGLE_SERVICE_ACCOUNT_JSON has no client_email or private_key. It must be a service account key, not an OAuth client."
    )
  }
  return {
    client_email: parsed.client_email,
    // A key pasted into an env file often has its line breaks written as \n.
    private_key: parsed.private_key.replace(/\\n/g, "\n"),
    token_uri:
      typeof parsed.token_uri === "string" ? parsed.token_uri : TOKEN_URI,
  }
}

function base64url(input: string | Buffer) {
  return Buffer.from(input).toString("base64url")
}

// A JWT signed with the account's private key (RS256), valid for an hour
// from `now` (in seconds). Google accepts it in exchange for an access token.
export function createServiceAccountJwt(
  account: ServiceAccount,
  scope: string,
  now: number
) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope,
      aud: account.token_uri,
      iat: now,
      exp: now + 3600,
    })
  )
  let signature: Buffer
  try {
    signature = createSign("RSA-SHA256")
      .update(`${header}.${claims}`)
      .sign(account.private_key)
  } catch {
    throw new StepInputError(
      "The private_key in GOOGLE_SERVICE_ACCOUNT_JSON can't be read. Paste the key file again, keeping its line breaks."
    )
  }
  return `${header}.${claims}.${base64url(signature)}`
}

// Access tokens last an hour; the worker reuses them between steps.
const tokens = new Map<string, { token: string; expiresAt: number }>()

async function getAccessToken(
  account: ServiceAccount,
  fetcher: Fetch,
  signal: AbortSignal
) {
  const cached = tokens.get(account.client_email)
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token

  const response = await fetcher(account.token_uri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: createServiceAccountJwt(
        account,
        SHEETS_SCOPE,
        Math.floor(Date.now() / 1000)
      ),
    }),
    signal,
  })
  const answer = (await response.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    error?: string
    error_description?: string
  }
  if (!response.ok || !answer.access_token) {
    const reason = answer.error_description ?? answer.error ?? response.status
    const message = `Google didn't accept the service account key: ${reason}`
    throw response.status >= 500
      ? new Error(message)
      : new StepInputError(
          `${message}. Check GOOGLE_SERVICE_ACCOUNT_JSON (the key may have been deleted).`
        )
  }
  tokens.set(account.client_email, {
    token: answer.access_token,
    expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000,
  })
  return answer.access_token
}

// "https://docs.google.com/spreadsheets/d/<id>/edit#gid=0" or a bare ID.
export function parseSpreadsheetId(input: string) {
  const text = input.trim()
  const fromUrl = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(text)
  if (fromUrl) return fromUrl[1]
  if (/^[A-Za-z0-9_-]{20,}$/.test(text)) return text
  throw new StepInputError(
    "Spreadsheet should be the sheet's link (https://docs.google.com/spreadsheets/d/…) or its ID"
  )
}

// A range on a tab, in the notation the API expects: 'My tab'!A1. Without a
// tab name the range is on the first tab.
export function sheetRange(sheet: string, cells: string) {
  const name = sheet.trim()
  return name ? `'${name.replace(/'/g, "''")}'!${cells}` : cells
}

type Cell = string | number | boolean

function toCell(value: unknown): Cell {
  if (value === null || value === undefined) return ""
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value
  }
  return JSON.stringify(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export const MAX_SHEET_ROWS = 5000

// Turns the step's "Rows" text into rows of cells. A list of objects (a
// typed Extract's output) becomes one column per key, in the order the keys
// first appear, and `header` holds those keys. A list of lists is used as it
// is; any other value becomes a single cell.
export function shapeRows(text: string): { header?: string[]; rows: Cell[][] } {
  const trimmed = text.trim()
  if (!trimmed) throw new StepInputError("Rows is required")
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new StepInputError(
      `Rows must be a list, such as a typed Extract's output. This isn't one: ${trimmed.slice(0, 80)}`
    )
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  if (items.length > MAX_SHEET_ROWS) {
    throw new StepInputError(
      `Rows has ${items.length} rows; the most one step adds is ${MAX_SHEET_ROWS}`
    )
  }

  if (items.length > 0 && items.every(isPlainObject)) {
    const header = [...new Set(items.flatMap((item) => Object.keys(item)))]
    return {
      header,
      rows: items.map((item) => header.map((key) => toCell(item[key]))),
    }
  }
  return {
    rows: items.map((item) =>
      Array.isArray(item)
        ? item.map(toCell)
        : isPlainObject(item)
          ? Object.values(item).map(toCell)
          : [toCell(item)]
    ),
  }
}

type ApiError = { error?: { code?: number; message?: string } }

// Google's error, in words that say what to do about it.
function sheetsError(
  status: number,
  body: ApiError,
  account: ServiceAccount,
  sheet: string
) {
  const message = body.error?.message ?? `Google Sheets answered ${status}`
  if (status === 403 && /has not been used|is disabled/i.test(message)) {
    return new StepInputError(
      "The Google Sheets API is turned off for the service account's Google Cloud project. Enable it there and try again."
    )
  }
  if (status === 403) {
    return new StepInputError(
      `Google Sheets can't edit this spreadsheet. Share it with ${account.client_email} as an Editor.`
    )
  }
  if (status === 404) {
    return new StepInputError(
      `The spreadsheet wasn't found. Check the link, and that it is shared with ${account.client_email}.`
    )
  }
  if (status === 400 && /unable to parse range/i.test(message)) {
    return new StepInputError(
      `This spreadsheet has no tab called "${sheet.trim()}"`
    )
  }
  const text = `Google Sheets: ${message} (${status})`
  return status === 429 || status >= 500
    ? new Error(text)
    : new StepInputError(text)
}

// Appends the rows after the last row of the tab and returns the step's
// outputs. For rows with named values, the names are written as a header row
// first when the tab's first row is empty.
export async function appendRows({
  account,
  spreadsheet,
  sheet = "",
  rows: rowsText,
  timeoutMs,
  fetch: fetcher = fetch,
}: {
  account: ServiceAccount
  spreadsheet: string
  sheet?: string
  rows: string
  timeoutMs: number
  fetch?: Fetch
}) {
  const id = parseSpreadsheetId(spreadsheet)
  const { header, rows } = shapeRows(rowsText)
  const url = `https://docs.google.com/spreadsheets/d/${id}`
  if (rows.length === 0) return { rows: 0, range: "", url }

  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const token = await getAccessToken(account, fetcher, signal)
    const call = async (path: string, init?: RequestInit) => {
      const response = await fetcher(`${SHEETS_API}/${id}/values/${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        signal,
      })
      const body = (await response.json().catch(() => ({}))) as ApiError &
        Record<string, unknown>
      if (!response.ok) {
        throw sheetsError(response.status, body, account, sheet)
      }
      return body
    }

    let values = rows
    if (header) {
      const firstRow = (await call(
        encodeURIComponent(sheetRange(sheet, "1:1"))
      )) as { values?: unknown[][] }
      if (!firstRow.values?.length) values = [header, ...rows]
    }

    // RAW stores text as text, so a cell that starts with "=" (from a web
    // page, say) can't turn into a formula.
    const result = (await call(
      `${encodeURIComponent(sheetRange(sheet, "A1"))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { method: "POST", body: JSON.stringify({ values }) }
    )) as { updates?: { updatedRange?: string } }

    return { rows: rows.length, range: result.updates?.updatedRange ?? "", url }
  } catch (error) {
    if (signal.aborted && !(error instanceof StepInputError)) {
      throw new Error(
        `Google Sheets did not answer within ${Math.round(timeoutMs / 1000)}s (timed out)`
      )
    }
    // fetch reports a network problem as a TypeError ("fetch failed").
    if (error instanceof TypeError) {
      const cause = error.cause instanceof Error ? error.cause : error
      throw new Error(`Could not reach Google Sheets: ${cause.message}`)
    }
    throw error
  }
}
