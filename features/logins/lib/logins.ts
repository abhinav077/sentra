// Saved logins: validation and small helpers shared by the page, the server
// and the run. No React or SDK imports, so the unit tests can load it.

export const LOGIN_LIMITS = {
  name: 60,
  loginUrl: 2000,
  username: 200,
  password: 500,
}

export type LoginInput = {
  name: string
  loginUrl: string
  username: string
  password: string
}

export type LoginFieldErrors = Partial<Record<keyof LoginInput, string>>

// The address as it is stored: http(s) only, with "https://" added when the
// scheme was left out. Null when it isn't a usable web address.
export function normalizeLoginUrl(raw: string) {
  const text = raw.trim()
  if (!text || /\s/.test(text)) return null
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  if (!url.hostname.includes(".") && url.hostname !== "localhost") return null
  // A password in the address would be stored and shown in the clear.
  if (url.username || url.password) return null
  return url.toString()
}

// Checks what the add / edit form sent. When editing, a blank password means
// "keep the one that is saved".
export function validateLogin(
  input: LoginInput,
  { passwordRequired }: { passwordRequired: boolean }
): { ok: true; value: LoginInput } | { ok: false; errors: LoginFieldErrors } {
  const errors: LoginFieldErrors = {}

  const name = input.name.trim()
  if (!name) errors.name = "Give this login a name."
  else if (name.length > LOGIN_LIMITS.name) {
    errors.name = `Keep the name under ${LOGIN_LIMITS.name} characters.`
  }

  const loginUrl = normalizeLoginUrl(input.loginUrl)
  if (!input.loginUrl.trim()) {
    errors.loginUrl = "Enter the address of the site's sign-in page."
  } else if (input.loginUrl.trim().length > LOGIN_LIMITS.loginUrl) {
    errors.loginUrl = "That address is too long."
  } else if (!loginUrl) {
    errors.loginUrl =
      "Enter a web address that starts with http:// or https://, for example https://example.com/login."
  }

  const username = input.username.trim()
  if (!username) errors.username = "Enter the username or email."
  else if (username.length > LOGIN_LIMITS.username) {
    errors.username = `Keep the username under ${LOGIN_LIMITS.username} characters.`
  }

  // Spaces can be part of a password, so it isn't trimmed.
  const password = input.password
  if (!password) {
    if (passwordRequired) errors.password = "Enter the password."
  } else if (password.length > LOGIN_LIMITS.password) {
    errors.password = `Keep the password under ${LOGIN_LIMITS.password} characters.`
  }

  if (Object.keys(errors).length > 0 || !loginUrl) return { ok: false, errors }
  return { ok: true, value: { name, loginUrl, username, password } }
}

// The site a login is for, as shown in lists: "app.example.com".
export function loginSite(loginUrl: string) {
  try {
    return new URL(loginUrl).hostname.replace(/^www\./, "")
  } catch {
    return loginUrl
  }
}

// Whether a database error is a broken unique rule (Postgres code 23505).
// Drizzle wraps the driver's error, so the cause chain is checked too.
export function isUniqueViolation(error: unknown) {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    if (typeof current !== "object") return false
    const { code, cause } = current as { code?: unknown; cause?: unknown }
    if (code === "23505") return true
    current = cause
  }
  return false
}

export function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  )
}

// The saved login whose kept browser session a run uses: the one picked in
// the first Log in step, in the order the steps run. A run has one browser,
// so it can only start from one kept session.
export function findRunLoginId(
  nodes: {
    id: string
    data: { type: string; values?: Record<string, string> }
  }[],
  order: string[]
) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  for (const id of order) {
    const node = byId.get(id)
    if (node?.data.type !== "login") continue
    const loginId = node.data.values?.login?.trim()
    return loginId && isUuid(loginId) ? loginId : undefined
  }
  return undefined
}

// Removes a secret from text that leaves the run (outputs, errors), in case a
// site echoes it back in a message or an address.
export function redactSecret(text: string, secret: string) {
  if (!secret) return text
  let clean = text.split(secret).join("•••")
  for (const encoded of [encodeURIComponent(secret), encodeURI(secret)]) {
    if (encoded !== secret) clean = clean.split(encoded).join("•••")
  }
  // Form posts write a space as "+".
  const form = encodeURIComponent(secret).replace(/%20/g, "+")
  if (form !== secret) clean = clean.split(form).join("•••")
  return clean
}

// Where a login's browser session is kept, as stored in
// saved_logins.browser_context_id: "local:<token>" names a Chrome profile
// folder on the machine running the worker; anything else is the ID of a
// Browserbase context.
const LOCAL_PREFIX = "local:"
const LOCAL_TOKEN = /^[A-Za-z0-9_-]{8,64}$/

export type KeptSessionRef =
  { kind: "local"; token: string } | { kind: "browserbase"; contextId: string }

export function parseSessionRef(stored: string | null | undefined) {
  if (!stored) return null
  if (stored.startsWith(LOCAL_PREFIX)) {
    const token = stored.slice(LOCAL_PREFIX.length)
    // The token becomes a folder name, so anything unexpected is ignored.
    return LOCAL_TOKEN.test(token)
      ? ({ kind: "local", token } satisfies KeptSessionRef)
      : null
  }
  return { kind: "browserbase", contextId: stored } satisfies KeptSessionRef
}

export function localSessionRef(token: string) {
  return `${LOCAL_PREFIX}${token}`
}
