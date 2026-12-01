import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

import {
  findRunLoginId,
  isUniqueViolation,
  isUuid,
  localSessionRef,
  LOGIN_LIMITS,
  loginSite,
  normalizeLoginUrl,
  parseSessionRef,
  redactSecret,
  validateLogin,
} from "../features/logins/lib/logins.ts"

const valid = {
  name: " Acme admin ",
  loginUrl: "example.com/login",
  username: " ada@example.com ",
  password: " pass word ",
}

test("a login URL must be a real http(s) address", () => {
  assert.equal(
    normalizeLoginUrl("example.com/login"),
    "https://example.com/login"
  )
  assert.equal(
    normalizeLoginUrl(" http://localhost:3000/signin "),
    "http://localhost:3000/signin"
  )
  for (const bad of [
    "",
    "not a url",
    "javascript:alert(1)",
    "ftp://example.com",
    "file:///etc/passwd",
    "https://intranet",
    "https://user:secret@example.com/login",
  ]) {
    assert.equal(normalizeLoginUrl(bad), null, bad)
  }
})

test("a new login needs every field; the password is kept as typed", () => {
  const checked = validateLogin(valid, { passwordRequired: true })
  assert.deepEqual(checked, {
    ok: true,
    value: {
      name: "Acme admin",
      loginUrl: "https://example.com/login",
      username: "ada@example.com",
      password: " pass word ",
    },
  })

  const empty = validateLogin(
    { name: " ", loginUrl: "", username: "", password: "" },
    { passwordRequired: true }
  )
  assert.equal(empty.ok, false)
  assert.deepEqual(Object.keys(empty.errors).sort(), [
    "loginUrl",
    "name",
    "password",
    "username",
  ])
})

test("editing may leave the password blank, and lengths are capped", () => {
  const kept = validateLogin(
    { ...valid, password: "" },
    { passwordRequired: false }
  )
  assert.equal(kept.ok && kept.value.password, "")

  const long = validateLogin(
    {
      name: "n".repeat(LOGIN_LIMITS.name + 1),
      loginUrl: `https://example.com/${"p".repeat(LOGIN_LIMITS.loginUrl)}`,
      username: "u".repeat(LOGIN_LIMITS.username + 1),
      password: "p".repeat(LOGIN_LIMITS.password + 1),
    },
    { passwordRequired: true }
  )
  assert.equal(long.ok, false)
  assert.equal(Object.keys(long.errors).length, 4)

  const badUrl = validateLogin(
    { ...valid, loginUrl: "javascript:alert(1)" },
    { passwordRequired: true }
  )
  assert.match(badUrl.errors.loginUrl, /http/)
})

test("small helpers: site name, unique violation, UUIDs", () => {
  assert.equal(loginSite("https://www.example.com/login?x=1"), "example.com")
  assert.equal(loginSite("nonsense"), "nonsense")

  assert.equal(isUniqueViolation({ code: "23505" }), true)
  // Drizzle wraps the driver's error.
  assert.equal(
    isUniqueViolation(
      Object.assign(new Error("Failed query"), { cause: { code: "23505" } })
    ),
    true
  )
  assert.equal(isUniqueViolation(new Error("boom")), false)
  assert.equal(isUniqueViolation({ code: "23503" }), false)
  assert.equal(isUniqueViolation(null), false)

  assert.equal(isUuid("0b0e7f5e-6c1c-4f0e-9a51-1d2b3c4d5e6f"), true)
  assert.equal(isUuid("0b0e7f5e"), false)
  assert.equal(isUuid("'; drop table saved_logins; --"), false)
})

test("a run keeps the session of its first Log in step", () => {
  const a = "11111111-1111-4111-8111-111111111111"
  const b = "22222222-2222-4222-8222-222222222222"
  const node = (id, type, values = {}) => ({ id, data: { type, values } })
  const nodes = [
    node("s", "start"),
    node("second", "login", { login: b }),
    node("open", "open-url", { url: "https://example.com" }),
    node("first", "login", { login: a }),
  ]

  assert.equal(findRunLoginId(nodes, ["s", "open", "first", "second"]), a)
  assert.equal(findRunLoginId(nodes, ["s", "second", "first"]), b)
  // A Log in step that isn't part of the run doesn't count.
  assert.equal(findRunLoginId(nodes, ["s", "open"]), undefined)
  // An unset or mangled value means no kept session, not a crash.
  assert.equal(
    findRunLoginId([node("l", "login", { login: "" })], ["l"]),
    undefined
  )
  assert.equal(
    findRunLoginId([node("l", "login", { login: "{{Start.id}}" })], ["l"]),
    undefined
  )
})

test("a secret is removed from text in every form a site may echo it", () => {
  const secret = "p@ss word/1"
  assert.equal(
    redactSecret(`Wrong password: ${secret}!`, secret),
    "Wrong password: •••!"
  )
  assert.equal(
    redactSecret(`https://x.test/?p=${encodeURIComponent(secret)}`, secret),
    "https://x.test/?p=•••"
  )
  assert.equal(
    redactSecret("https://x.test/?p=p%40ss+word%2F1&a=1", secret),
    "https://x.test/?p=•••&a=1"
  )
  assert.equal(redactSecret("nothing here", secret), "nothing here")
  assert.equal(redactSecret("unchanged", ""), "unchanged")
})

test("where a session is kept is read from the stored reference", () => {
  assert.equal(parseSessionRef(null), null)
  assert.deepEqual(parseSessionRef(localSessionRef("abcDEF_123-x")), {
    kind: "local",
    token: "abcDEF_123-x",
  })
  assert.deepEqual(parseSessionRef("ctx_123"), {
    kind: "browserbase",
    contextId: "ctx_123",
  })
  // A local token becomes a folder name, so a path is never accepted.
  assert.equal(parseSessionRef("local:../../etc"), null)
  assert.equal(parseSessionRef("local:"), null)
})

// The password is write-only: these checks fail if a query other than the
// run's starts returning the column, or if the step starts caching or logging.
test("only the run reads the password column", () => {
  const data = readFileSync(
    new URL("../features/logins/data.ts", import.meta.url),
    "utf8"
  )
  const listed = data.slice(
    data.indexOf("const listed = {"),
    data.indexOf("}", data.indexOf("const listed = {"))
  )
  assert.doesNotMatch(listed, /password/)
  // One unrestricted select, in getLoginForRun.
  assert.equal(data.match(/\.select\(\)/g)?.length, 1)
  assert.match(data, /getLoginForRun[\s\S]*?\.select\(\)/)
  assert.doesNotMatch(data, /returning\(\)/)

  for (const file of [
    "../features/logins/actions.ts",
    "../features/logins/manage.ts",
    "../features/logins/use-saved-logins.ts",
    "../features/logins/components/logins-view.tsx",
    "../features/workflows/components/login-input.tsx",
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8")
    assert.doesNotMatch(source, /getLoginForRun|decryptSecret/, file)
  }
})

// The Log in step types the password itself. These fail if it starts handing
// it to an AI call, caching it, or putting the page's own error into a message.
test("the Log in step keeps the password away from the AI and the cache", () => {
  const step = readFileSync(
    new URL("../src/trigger/login.ts", import.meta.url),
    "utf8"
  )
  assert.doesNotMatch(step, /variables\s*:/)
  assert.doesNotMatch(step, /\.(act|extract|agent)\(/)
  assert.doesNotMatch(step, /step-cache|saveCachedActions|run-store/)
  // The one AI call takes a fixed instruction, and comes before any typing.
  assert.equal(step.match(/stagehand\.observe\(/g)?.length, 1)
  assert.ok(
    step.indexOf("form = await askAi()") <
      step.indexOf('fill(page, form.password, password, "password")')
  )
  // Only names and the site go to the run log.
  assert.equal(step.match(/logger\.\w+\(/g)?.length, 2)
  assert.match(
    step,
    /logger\.info\("Signing in with a saved login", \{\s*login: saved\.name,\s*site,\s*keptSession: [^\n]+\n {2}\}\)/
  )

  const executors = readFileSync(
    new URL("../src/trigger/executors.ts", import.meta.url),
    "utf8"
  )
  assert.match(
    executors,
    /"open-url": async[\s\S]*?\n {2}\},\n\n {2}login: async/
  )
})
