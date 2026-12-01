import { encryptSecret } from "@/lib/secrets"
import { forgetBrowserSession } from "./browser-session"
import {
  deleteLogin,
  getLogin,
  insertLogin,
  setLoginSession,
  updateLogin,
  type SavedLoginSummary,
} from "./data"
import {
  isUniqueViolation,
  validateLogin,
  type LoginFieldErrors,
  type LoginInput,
} from "./lib/logins"

// What the Saved logins page does, as plain functions that take the org. The
// server actions in actions.ts check who is asking and call these.
//
// A password only ever travels inwards: it is encrypted here and nothing
// returns it (or its ciphertext) again.

export type LoginResult =
  | { ok: true; login: SavedLoginSummary }
  // `errors` are per field; `message` is for a toast.
  | { ok: false; message: string; errors?: LoginFieldErrors }

export type LoginActionResult = { ok: true } | { ok: false; message: string }

const NOT_FOUND = "This saved login no longer exists."

function invalid(errors: LoginFieldErrors): LoginResult {
  return { ok: false, message: "Check the highlighted fields.", errors }
}

function duplicateName(name: string): LoginResult {
  const message = `You already have a saved login called "${name}". Pick another name.`
  return { ok: false, message, errors: { name: message } }
}

function encrypt(password: string) {
  try {
    return encryptSecret(password)
  } catch {
    // The key is missing or malformed: a server setting, not the user's input.
    return null
  }
}

const NO_KEY: LoginResult = {
  ok: false,
  message:
    "Passwords can't be saved yet: the server is missing its ENCRYPTION_KEY setting.",
}

export async function addLogin(
  orgId: string,
  userId: string | null,
  input: LoginInput
): Promise<LoginResult> {
  const checked = validateLogin(input, { passwordRequired: true })
  if (!checked.ok) return invalid(checked.errors)
  const { name, loginUrl, username } = checked.value

  const password = encrypt(checked.value.password)
  if (!password) return NO_KEY

  try {
    const login = await insertLogin({
      orgId,
      name,
      loginUrl,
      username,
      password,
      createdBy: userId,
    })
    return { ok: true, login }
  } catch (error) {
    if (isUniqueViolation(error)) return duplicateName(name)
    throw error
  }
}

// A blank password keeps the saved one.
export async function editLogin(
  orgId: string,
  id: string,
  input: LoginInput
): Promise<LoginResult> {
  const checked = validateLogin(input, { passwordRequired: false })
  if (!checked.ok) return invalid(checked.errors)
  const { name, loginUrl, username } = checked.value

  const current = await getLogin(orgId, id)
  if (!current) return { ok: false, message: NOT_FOUND }

  const password = checked.value.password
    ? encrypt(checked.value.password)
    : undefined
  if (password === null) return NO_KEY

  // A kept session belongs to the account that signed in. Once the account or
  // the site changes it would sign the workflow in as the old one.
  const forget =
    current.browserContextId !== null &&
    (password !== undefined ||
      username !== current.username ||
      loginUrl !== current.loginUrl)

  try {
    const login = await updateLogin(orgId, id, {
      name,
      loginUrl,
      username,
      ...(password ? { password } : {}),
      ...(forget ? { browserContextId: null } : {}),
    })
    if (!login) return { ok: false, message: NOT_FOUND }
    if (forget) await forgetBrowserSession(current.browserContextId)
    return { ok: true, login }
  } catch (error) {
    if (isUniqueViolation(error)) return duplicateName(name)
    throw error
  }
}

export async function removeLogin(
  orgId: string,
  id: string
): Promise<LoginActionResult> {
  const removed = await deleteLogin(orgId, id)
  if (!removed) return { ok: false, message: NOT_FOUND }
  await forgetBrowserSession(removed.browserContextId)
  return { ok: true }
}

// "Forget saved session": the next run starts from an empty browser and signs
// in again.
export async function forgetLoginSession(
  orgId: string,
  id: string
): Promise<LoginActionResult> {
  const current = await getLogin(orgId, id)
  if (!current) return { ok: false, message: NOT_FOUND }
  if (current.browserContextId === null) return { ok: true }

  // Only clean up the session that was actually taken off the record. If a
  // run replaced it in the meantime, there is nothing left to forget.
  if (await setLoginSession(orgId, id, current.browserContextId, null)) {
    await forgetBrowserSession(current.browserContextId)
  }
  return { ok: true }
}
