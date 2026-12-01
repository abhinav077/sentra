import type { Stagehand } from "@browserbasehq/stagehand"
import { logger } from "@trigger.dev/sdk"

import { getLoginForRun, markLoginUsed } from "@/features/logins/data"
import {
  findChallenge,
  findLoginForm,
  loginFormFromActions,
  READ_LOGIN_PAGE,
  samePage,
  type LoginForm,
  type LoginPageSnapshot,
} from "@/features/logins/lib/login-page"
import { isUuid, loginSite, redactSecret } from "@/features/logins/lib/logins"
import { decryptSecret } from "@/lib/secrets"
import { keptSessionOf } from "./browser"
import type { ExecutorContext } from "./executors"
import { StepInputError } from "./retry"

// The Log in step: signs in to a site with a saved login, or carries on when
// the browser's kept session is still signed in.
//
// The password never reaches the AI or a log. Where that guarantee comes from:
// - It is decrypted here, inside the run, and held in one local variable.
// - It is typed with locator.fill(), which talks to the browser directly
//   (Chrome DevTools Protocol). Stagehand's act() with `variables` was not
//   used: it keeps the value out of the prompt too, but hands the filled-in
//   arguments to its own logger when an action fails.
// - The fields are found by rules that read the page (READ_LOGIN_PAGE). Only
//   when those find nothing is the AI asked where the fields are, and that
//   happens before anything is typed. No AI call is made once the password is
//   on the page, and the field is emptied again if the step fails.
// - Nothing derived from it is returned, thrown or logged: outputs and error
//   messages are fixed texts, and any text taken from the page passes through
//   redactSecret() first. The step is never cached (step_cache holds Act
//   steps only) and its only stored field is the saved login's ID.
// - Stagehand's logger (forwarded to the run log in browser.ts) never sees
//   locator calls. Its optional debug log of every browser message, written to
//   disk when BROWSERBASE_CONFIG_DIR is set, would: don't set that variable
//   on a worker.

type Page = NonNullable<ReturnType<Stagehand["context"]["activePage"]>>

const POLL_MS = 400
const ERROR_WORDS =
  /incorrect|invalid|wrong|not (match|recogni[sz]ed?|found|correct|valid)|doesn(’|')?t match|didn(’|')?t match|try again|failed|denied|unable to|locked|disabled|suspended|too many/i

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

// The page mid-navigation can't be read; the caller tries again.
async function readPage(page: Page) {
  try {
    return await page.evaluate<LoginPageSnapshot>(READ_LOGIN_PAGE)
  } catch {
    return null
  }
}

// Reads the page until a sign-in form shows up or `maxMs` pass. Forms drawn by
// scripts appear a moment after the page loads.
async function waitForForm(page: Page, maxMs: number) {
  const until = Date.now() + maxMs
  let snapshot: LoginPageSnapshot | null = null
  for (;;) {
    const current = await readPage(page)
    if (current) {
      snapshot = current
      const form = findLoginForm(current)
      if (form) return { snapshot, form }
    }
    if (Date.now() >= until) return { snapshot, form: null }
    await sleep(POLL_MS)
  }
}

// Asks the AI where the sign-in fields are, for pages the rules can't read
// (fields inside frames or custom elements). Only ever called before the
// password is typed, so the page it describes to the AI holds no secret.
async function observeLoginForm(stagehand: Stagehand, timeoutMs: number) {
  const actions = await stagehand.observe(
    "Find the fields of the sign-in form on this page: the username or email " +
      "input, the password input, and the button that submits the form. " +
      "Return nothing if this page has no sign-in form.",
    { timeout: timeoutMs }
  )
  return loginFormFromActions(actions)
}

// Types into a field without the AI. The browser's own error is dropped so
// nothing about the typed value can end up in a message.
async function fill(page: Page, selector: string, value: string, what: string) {
  try {
    await page.deepLocator(selector).fill(value)
  } catch {
    throw new Error(`Could not type into the ${what} field`)
  }
}

async function submit(page: Page, form: LoginForm) {
  if (form.submit) {
    try {
      await page.deepLocator(form.submit).click()
      return
    } catch {
      // Fall back to the keyboard.
    }
  }
  // The field typed into last still has the focus.
  await page.keyPress("Enter")
}

type Outcome =
  | { status: "signed-in" }
  | { status: "password"; form: Extract<LoginForm, { kind: "password" }> }
  | { status: "rejected"; said?: string }
  | { status: "captcha" }
  | { status: "code" }

// Watches the page after a form was submitted, for up to `maxMs`:
// - the form is gone and stays gone → signed in
// - a password form appears (after a username-only form) → "password"
// - the form is back with an error, or emptied → rejected
// - a CAPTCHA or a verification code is asked for
async function waitForOutcome(
  page: Page,
  submitted: LoginForm,
  maxMs: number
): Promise<Outcome> {
  const startedAt = Date.now()
  let goneSince: number | undefined
  let errorSeen = 0
  let clearedSince: number | undefined
  let said: string | undefined

  while (Date.now() - startedAt < maxMs) {
    await sleep(POLL_MS)
    const snapshot = await readPage(page)
    if (!snapshot) {
      goneSince = undefined
      continue
    }
    const form = findLoginForm(snapshot)
    const challenge = findChallenge(snapshot)
    const error = snapshot.alerts.find((text) => ERROR_WORDS.test(text))
    said = error ?? said

    if (submitted.kind === "username" && form?.kind === "password") {
      return { status: "password", form }
    }

    if (!form) {
      if (challenge) return { status: challenge }
      // Gone for over a second on a page that has finished loading: not just
      // the gap between two pages, or a code prompt that is still on its way.
      goneSince ??= Date.now()
      const gone = Date.now() - goneSince
      if (gone >= 1200 && (!snapshot.loading || gone >= 5000)) {
        return { status: "signed-in" }
      }
      continue
    }
    goneSince = undefined

    // The form is still (or again) on the page.
    errorSeen = error ? errorSeen + 1 : 0
    if (errorSeen >= 2) return { status: "rejected", said: error }

    const password =
      form.kind === "password"
        ? snapshot.passwords.find((field) => field.xpath === form.password)
        : undefined
    if (submitted.kind === "password" && password && !password.filled) {
      // The page came back with an empty form.
      clearedSince ??= Date.now()
      if (Date.now() - clearedSince >= 3000) {
        return challenge === "captcha"
          ? { status: "captcha" }
          : { status: "rejected", said }
      }
    } else {
      clearedSince = undefined
    }
  }

  const last = await readPage(page)
  if (last && findChallenge(last) === "captcha") return { status: "captcha" }
  return { status: "rejected", said }
}

export async function logIn({
  orgId,
  values,
  getStagehand,
  timeoutMs,
  note,
}: ExecutorContext) {
  const loginId = values.login?.trim()
  if (!loginId) throw new StepInputError("Pick a saved login for this step")

  // Always looked up within the run's org: an ID from another org (a copied
  // workflow, a crafted request) finds nothing.
  const saved = isUuid(loginId)
    ? await getLoginForRun(orgId, loginId)
    : undefined
  if (!saved) {
    throw new StepInputError(
      "This step's saved login no longer exists. Pick another one in the step, or add it again under Saved logins."
    )
  }

  let password: string
  try {
    password = decryptSecret(saved.password)
  } catch {
    throw new StepInputError(
      `The password of "${saved.name}" can't be read (the server's encryption key may have changed). Open Saved logins and enter the password again.`
    )
  }

  const site = loginSite(saved.loginUrl)
  const clean = (text: string) => redactSecret(text, password)
  const deadline = Date.now() + timeoutMs - 3000
  // How long a wait may take: `ms`, or less when the step is short of time.
  const within = (ms: number) => {
    const left = deadline - Date.now()
    if (left <= 0) throw new Error(`Signing in to ${site} timed out`)
    return Math.min(ms, left)
  }

  const stagehand = await getStagehand()
  const page = stagehand.context.activePage() ?? stagehand.context.pages()[0]
  if (!page) throw new Error("No browser page is available")

  // A browser that has just started from nothing can't be signed in yet, so
  // a missing form there means the sign-in page is wrong, not "signed in".
  const kept = keptSessionOf(stagehand)
  const fresh =
    /^(about:blank|chrome:\/\/new-?tab[^/]*\/?)?$/.test(page.url()) &&
    (!kept || kept.isNew)

  logger.info("Signing in with a saved login", {
    login: saved.name,
    site,
    keptSession: kept?.loginId === saved.id,
  })

  await page.goto(saved.loginUrl, {
    waitUntil: "domcontentloaded",
    timeoutMs: within(30_000),
  })
  if (page.url().startsWith("chrome-error://")) {
    throw new Error(
      `${saved.loginUrl} could not be loaded. The address may be wrong, or the site may be down.`
    )
  }
  await page.waitForLoadState("load", within(5000)).catch(() => undefined)

  // Tokens the step spends when it has to ask the AI where the fields are.
  // Stagehand's metrics are one object that keeps counting, so the numbers
  // are copied out.
  const readTokens = async () => {
    const metrics = await stagehand.metrics
    return {
      inputTokens: metrics.totalPromptTokens,
      outputTokens:
        metrics.totalCompletionTokens + metrics.totalReasoningTokens,
    }
  }
  let usedAi = false
  const before = await readTokens().catch(() => undefined)
  const askAi = async () => {
    usedAi = true
    logger.info("No sign-in form was recognized; asking the AI to find one")
    return observeLoginForm(stagehand, within(25_000))
  }
  const noteUsage = async () => {
    if (!usedAi || !before) return
    const after = await readTokens().catch(() => undefined)
    if (!after) return
    note({
      usage: {
        inputTokens: after.inputTokens - before.inputTokens,
        outputTokens: after.outputTokens - before.outputTokens,
      },
    })
  }

  const signedIn = async (sessionReused: boolean) => {
    await noteUsage()
    await markLoginUsed(orgId, saved.id).catch(() => undefined)
    return {
      url: clean(page.url()),
      loggedIn: true,
      sessionReused,
      message: sessionReused
        ? `Already signed in to ${site}: the session kept from an earlier run still works.`
        : `Signed in to ${site} with "${saved.name}".`,
    }
  }

  // Does the page ask for a sign-in? A kept session that was sent on to
  // another page is given less time to show a form.
  const sentOn = !fresh && !samePage(page.url(), saved.loginUrl)
  const first = await waitForForm(page, within(sentOn ? 1200 : 3000))
  let form = first.form
  if (!form) {
    if (first.snapshot && findChallenge(first.snapshot) === "captcha") {
      throw new StepInputError(
        `${site} is showing a CAPTCHA before its sign-in form, which a saved login can't solve.`
      )
    }
    const movedOn = !samePage(page.url(), saved.loginUrl)
    // Sent on to another page with no form: the kept session is signed in.
    if (!fresh && movedOn) return signedIn(true)

    form = await askAi()
    if (!form) {
      if (!fresh) return signedIn(true)
      await noteUsage()
      throw new StepInputError(
        `No sign-in form was found at ${saved.loginUrl}. Open the site's sign-in page in your browser and copy its address into the saved login.`
      )
    }
  }

  // From here on the password may be on the page: no more AI calls. If the
  // step fails, the field is emptied before the error leaves.
  let typedInto: string | undefined
  try {
    if (form.username) {
      await fill(page, form.username, saved.username, "username")
    }

    if (form.kind === "username") {
      // The site asks for the username first and the password on the next
      // screen.
      await submit(page, form)
      const next = await waitForOutcome(page, form, within(12_000))
      if (next.status === "password") {
        form = next.form
      } else if (next.status === "captcha" || next.status === "code") {
        throw challengeError(next.status, site)
      } else if (next.status === "rejected") {
        throw new StepInputError(
          `${site} didn't accept the username of "${saved.name}".` +
            (next.said ? ` The site said: "${clean(next.said)}"` : "") +
            " Check it under Saved logins."
        )
      } else {
        // The rules see no password form. The AI may (the password hasn't
        // been typed yet).
        const found = usedAi ? await askAi() : null
        if (found?.kind !== "password") {
          throw new StepInputError(
            `After the username, ${site} didn't ask for a password. Saved logins only work with sites that sign in with a username and a password.`
          )
        }
        form = found
      }
    }

    typedInto = form.password
    await fill(page, form.password, password, "password")
    await submit(page, form)

    const outcome = await waitForOutcome(page, form, within(15_000))
    if (outcome.status === "captcha" || outcome.status === "code") {
      throw challengeError(outcome.status, site)
    }
    if (outcome.status !== "signed-in") {
      const said = outcome.status === "rejected" ? outcome.said : undefined
      // Not retried: repeating a wrong password can lock the account.
      throw new StepInputError(
        `${site} didn't accept the username and password of "${saved.name}".` +
          (said ? ` The site said: "${clean(said)}"` : "") +
          " Check them under Saved logins."
      )
    }
    return await signedIn(false)
  } catch (error) {
    if (typedInto) {
      await page
        .deepLocator(typedInto)
        .fill("")
        .catch(() => undefined)
    }
    await noteUsage().catch(() => undefined)
    throw error
  }
}

function challengeError(kind: "captcha" | "code", site: string) {
  return new StepInputError(
    kind === "captcha"
      ? `${site} asks for a CAPTCHA, which a saved login can't solve.`
      : `${site} asks for a verification code after the password, which a saved login can't enter. Turn off two-step sign-in for this account, or use an account without it.`
  )
}
