import assert from "node:assert/strict"
import { createVerify, generateKeyPairSync } from "node:crypto"
import test from "node:test"

import { StepInputError } from "../src/trigger/retry.ts"
import {
  appendRows,
  createServiceAccountJwt,
  parseServiceAccount,
  parseSpreadsheetId,
  shapeRows,
  sheetRange,
} from "../src/trigger/sheets.ts"

// A throwaway key pair; no real Google account is involved in these tests.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})
const keyFile = (email = "bot@project.iam.gserviceaccount.com") => ({
  type: "service_account",
  client_email: email,
  private_key: privateKey,
  token_uri: "https://oauth2.googleapis.com/token",
})

test("the service account key is read from JSON, escaped JSON or base64", () => {
  const json = JSON.stringify(keyFile())
  const account = parseServiceAccount(json)
  assert.equal(account.client_email, "bot@project.iam.gserviceaccount.com")
  assert.equal(account.private_key, privateKey)

  // In an env file the key's line breaks often arrive as a literal \n.
  const escaped = JSON.stringify({
    ...keyFile(),
    private_key: privateKey.replace(/\n/g, "\\n"),
  })
  assert.equal(parseServiceAccount(escaped).private_key, privateKey)
  assert.equal(
    parseServiceAccount(Buffer.from(json).toString("base64")).private_key,
    privateKey
  )
  assert.equal(
    parseServiceAccount('{"client_email":"a@b.c","private_key":"k"}').token_uri,
    "https://oauth2.googleapis.com/token"
  )
})

test("a missing or unusable key says what to set", () => {
  for (const missing of [undefined, "", "   "]) {
    assert.throws(
      () => parseServiceAccount(missing),
      (error) =>
        error instanceof StepInputError &&
        /GOOGLE_SERVICE_ACCOUNT_JSON is not configured/.test(error.message)
    )
  }
  assert.throws(() => parseServiceAccount("{not json"), /not valid JSON/)
  assert.throws(
    () => parseServiceAccount('{"client_id":"x"}'),
    /no client_email or private_key/
  )
  assert.throws(
    () =>
      createServiceAccountJwt(
        { ...keyFile(), private_key: "not a key" },
        "scope",
        0
      ),
    /private_key .* can't be read/
  )
})

test("the JWT is signed with RS256 and carries the claims Google expects", () => {
  const account = parseServiceAccount(JSON.stringify(keyFile()))
  const scope = "https://www.googleapis.com/auth/spreadsheets"
  const jwt = createServiceAccountJwt(account, scope, 1_700_000_000)
  const [header, claims, signature] = jwt.split(".")
  const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString())

  assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" })
  assert.deepEqual(decode(claims), {
    iss: "bot@project.iam.gserviceaccount.com",
    scope,
    aud: "https://oauth2.googleapis.com/token",
    iat: 1_700_000_000,
    exp: 1_700_003_600,
  })
  assert.doesNotMatch(jwt, /[+/=]/)
  assert.equal(
    createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature, "base64url")),
    true
  )
})

test("the spreadsheet is found from its link or its ID", () => {
  const id = "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
  assert.equal(
    parseSpreadsheetId(
      `https://docs.google.com/spreadsheets/d/${id}/edit?gid=0#gid=0`
    ),
    id
  )
  assert.equal(parseSpreadsheetId(` ${id} `), id)
  assert.throws(() => parseSpreadsheetId("my sheet"), StepInputError)
  assert.throws(() => parseSpreadsheetId("https://example.com/x"), /link/)
})

test("tab names are quoted for the API", () => {
  assert.equal(sheetRange("Sheet1", "A1"), "'Sheet1'!A1")
  assert.equal(sheetRange(" Bob's prices ", "1:1"), "'Bob''s prices'!1:1")
  assert.equal(sheetRange("", "A1"), "A1")
})

test("rows with named values become columns in key order", () => {
  assert.deepEqual(
    shapeRows(
      JSON.stringify([
        { title: "A", price: 5, in_stock: true },
        { title: "B", price: null, link: "https://b.test", tags: ["x", "y"] },
      ])
    ),
    {
      header: ["title", "price", "in_stock", "link", "tags"],
      rows: [
        ["A", 5, true, "", ""],
        ["B", "", "", "https://b.test", '["x","y"]'],
      ],
    }
  )
})

test("lists of lists, plain values and single rows are accepted too", () => {
  assert.deepEqual(shapeRows('[["a", 1], ["b", null]]'), {
    rows: [
      ["a", 1],
      ["b", ""],
    ],
  })
  assert.deepEqual(shapeRows('["x", "y"]'), { rows: [["x"], ["y"]] })
  assert.deepEqual(shapeRows('{"name":"Ada","age":36}'), {
    header: ["name", "age"],
    rows: [["Ada", 36]],
  })
  assert.deepEqual(shapeRows('[{"a":1}, ["b"]]'), { rows: [[1], ["b"]] })
  assert.deepEqual(shapeRows("[]"), { rows: [] })
  assert.throws(() => shapeRows("just words"), /Rows must be a list/)
  assert.throws(() => shapeRows("  "), /Rows is required/)
  assert.throws(
    () => shapeRows(JSON.stringify(Array.from({ length: 5001 }, () => [1]))),
    /5001 rows/
  )
})

// Google, played by a function: the token endpoint and the Sheets API.
function fakeGoogle({ firstRow, append, token } = {}) {
  const calls = []
  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  const fetch = async (url, init = {}) => {
    const address = String(url)
    calls.push({ url: address, init })
    if (address === "https://oauth2.googleapis.com/token") {
      return token ?? json(200, { access_token: "ya29.test", expires_in: 3600 })
    }
    if (address.includes(":append")) {
      return (
        append ??
        json(200, {
          updates: { updatedRange: "'Prices'!A2:B3", updatedRows: 2 },
        })
      )
    }
    return firstRow ?? json(200, { range: "'Prices'!A1:Z1" })
  }
  return { fetch, calls }
}

const ID = "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
const ROWS = JSON.stringify([
  { title: "A", price: 5 },
  { title: "=B()", price: 7 },
])
let accounts = 0
// A new account each time, so one test's cached token isn't used by the next.
const freshAccount = () =>
  parseServiceAccount(
    JSON.stringify(keyFile(`bot${++accounts}@project.iam.gserviceaccount.com`))
  )

test("rows are appended with a header when the tab is empty", async () => {
  const google = fakeGoogle()
  const account = freshAccount()
  const result = await appendRows({
    account,
    spreadsheet: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
    sheet: "Prices",
    rows: ROWS,
    timeoutMs: 5000,
    fetch: google.fetch,
  })
  assert.deepEqual(result, {
    rows: 2,
    range: "'Prices'!A2:B3",
    url: `https://docs.google.com/spreadsheets/d/${ID}`,
  })

  const [token, check, append] = google.calls
  assert.equal(google.calls.length, 3)
  // The token request carries a JWT signed by the account.
  const form = new URLSearchParams(String(token.init.body))
  assert.equal(
    form.get("grant_type"),
    "urn:ietf:params:oauth:grant-type:jwt-bearer"
  )
  const [header, claims, signature] = form.get("assertion").split(".")
  assert.ok(
    createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature, "base64url"))
  )
  assert.equal(
    JSON.parse(Buffer.from(claims, "base64url").toString()).iss,
    account.client_email
  )

  assert.equal(
    check.url,
    `https://sheets.googleapis.com/v4/spreadsheets/${ID}/values/'Prices'!1%3A1`
  )
  assert.equal(check.init.headers.Authorization, "Bearer ya29.test")
  assert.equal(
    append.url,
    `https://sheets.googleapis.com/v4/spreadsheets/${ID}/values/'Prices'!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`
  )
  assert.equal(append.init.method, "POST")
  assert.deepEqual(JSON.parse(append.init.body), {
    values: [
      ["title", "price"],
      ["A", 5],
      ["=B()", 7],
    ],
  })
})

test("no header is added to a tab that already has one, and the token is reused", async () => {
  const account = freshAccount()
  const first = fakeGoogle({
    firstRow: new Response(JSON.stringify({ values: [["title", "price"]] })),
  })
  const options = { account, spreadsheet: ID, rows: ROWS, timeoutMs: 5000 }
  await appendRows({ ...options, fetch: first.fetch })
  assert.deepEqual(JSON.parse(first.calls[2].init.body).values, [
    ["A", 5],
    ["=B()", 7],
  ])
  // Without a tab name the range is on the first tab.
  assert.match(first.calls[1].url, /\/values\/1%3A1$/)
  assert.match(first.calls[2].url, /\/values\/A1:append\?/)

  const second = fakeGoogle()
  await appendRows({ ...options, fetch: second.fetch })
  assert.equal(second.calls.length, 2)
  assert.ok(!second.calls.some((call) => call.url.includes("oauth2")))

  // Rows without names are appended as they are, with no look at the tab.
  const plain = fakeGoogle()
  await appendRows({ ...options, rows: '[["a",1]]', fetch: plain.fetch })
  assert.equal(plain.calls.length, 1)
  assert.deepEqual(JSON.parse(plain.calls[0].init.body), { values: [["a", 1]] })

  const none = fakeGoogle()
  const empty = await appendRows({ ...options, rows: "[]", fetch: none.fetch })
  assert.equal(empty.rows, 0)
  assert.equal(none.calls.length, 0)
})

test("Google's refusals say what to do", async () => {
  const error = (status, message) =>
    new Response(JSON.stringify({ error: { code: status, message } }), {
      status,
    })
  const attempt = (overrides, sheet = "Prices") => {
    const account = freshAccount()
    return {
      account,
      result: appendRows({
        account,
        spreadsheet: ID,
        sheet,
        rows: ROWS,
        timeoutMs: 5000,
        fetch: fakeGoogle(overrides).fetch,
      }),
    }
  }

  const denied = attempt({
    firstRow: error(403, "The caller does not have permission"),
  })
  await assert.rejects(denied.result, (failure) => {
    assert.ok(failure instanceof StepInputError)
    assert.ok(
      failure.message.includes(
        `Share it with ${denied.account.client_email} as an Editor`
      )
    )
    return true
  })
  await assert.rejects(
    attempt({
      firstRow: error(
        403,
        "Google Sheets API has not been used in project 1 before or it is disabled."
      ),
    }).result,
    /Sheets API is turned off/
  )
  await assert.rejects(
    attempt({ firstRow: error(404, "Requested entity was not found.") }).result,
    /spreadsheet wasn't found/
  )
  await assert.rejects(
    attempt(
      { firstRow: error(400, "Unable to parse range: 'Nope'!1:1") },
      "Nope"
    ).result,
    /no tab called "Nope"/
  )
  await assert.rejects(
    attempt({ append: error(503, "The service is currently unavailable.") })
      .result,
    (failure) =>
      !(failure instanceof StepInputError) && /503/.test(failure.message)
  )
  await assert.rejects(
    attempt({
      token: new Response(
        JSON.stringify({
          error: "invalid_grant",
          error_description: "Invalid JWT Signature.",
        }),
        { status: 400 }
      ),
    }).result,
    (failure) =>
      failure instanceof StepInputError &&
      /didn't accept the service account key: Invalid JWT Signature/.test(
        failure.message
      )
  )
})
