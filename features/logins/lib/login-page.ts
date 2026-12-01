// Reading a sign-in page for the Log in step: a script that lists the page's
// fields and buttons, and the rules that decide what they mean. The rules are
// plain functions (no browser, no AI), so the unit tests cover them.

export type PageField = {
  // "xpath=/html[1]/body[1]/…", as Stagehand's locators take it.
  xpath: string
  // Which <form> the field is in (-1 = none), and its place in the page.
  form: number
  order: number
  type: string
  // Its name, id, placeholder and label, lower-cased, for matching.
  hint: string
  autocomplete: string
  // Takes a short number (a verification code box).
  numeric: boolean
  filled: boolean
}

export type PageButton = {
  xpath: string
  form: number
  order: number
  text: string
  submit: boolean
}

export type LoginPageSnapshot = {
  url: string
  // The page hasn't finished loading.
  loading: boolean
  title: string
  heading: string
  // Password fields the visitor can see, and how many are hidden.
  passwords: PageField[]
  hiddenPasswords: number
  // Visible text-like fields (text, email, phone…).
  inputs: PageField[]
  buttons: PageButton[]
  // A CAPTCHA widget or image is showing.
  captcha: boolean
  // Text of visible error banners.
  alerts: string[]
  // The start of the page's visible text.
  text: string
}

// Runs in the page and returns a LoginPageSnapshot. A string rather than a
// function, so no bundler rewrites it on the way to the browser. It only
// reads the page: nothing is changed and no field value leaves it.
export const READ_LOGIN_PAGE = `(() => {
  const visible = (el) => {
    if (!el.isConnected) return false
    const style = getComputedStyle(el)
    if (style.display === "none" || style.visibility === "hidden") return false
    if (Number(style.opacity) === 0) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 1 && rect.height > 1
  }
  const xpath = (el) => {
    const parts = []
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      let index = 1
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.localName === node.localName) index++
      }
      parts.unshift(node.localName + "[" + index + "]")
    }
    return "xpath=/" + parts.join("/")
  }
  const short = (value, max) =>
    String(value || "").replace(/\\s+/g, " ").trim().slice(0, max)
  const forms = Array.from(document.forms)
  const controls = Array.from(
    document.querySelectorAll("input, button, [role=button]")
  )
  const TEXT_TYPES = ["text", "email", "tel", "number", "url", "search", ""]

  const passwords = []
  const inputs = []
  const buttons = []
  let hiddenPasswords = 0

  controls.forEach((el, order) => {
    const tag = el.localName
    const type = (el.getAttribute("type") || "").toLowerCase()
    const form = el.form ? forms.indexOf(el.form) : -1
    const shown = visible(el) && !el.disabled

    if (tag === "input" && type === "password") {
      if (!shown) {
        hiddenPasswords++
        return
      }
    }
    if (!shown) return

    if (tag === "input" && (type === "password" || TEXT_TYPES.includes(type))) {
      if (el.readOnly) return
      const labels = Array.from(el.labels || []).map((l) => l.innerText)
      const maxLength = el.maxLength > 0 ? el.maxLength : 0
      const field = {
        xpath: xpath(el),
        form,
        order,
        type: type || "text",
        hint: short(
          [el.name, el.id, el.placeholder, el.getAttribute("aria-label")]
            .concat(labels)
            .join(" "),
          200
        ).toLowerCase(),
        autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
        numeric:
          el.inputMode === "numeric" ||
          type === "tel" ||
          type === "number" ||
          (maxLength > 0 && maxLength <= 8),
        filled: el.value.length > 0,
      }
      if (type === "password") passwords.push(field)
      else inputs.push(field)
      return
    }

    const isButton =
      tag === "button" ||
      el.getAttribute("role") === "button" ||
      (tag === "input" && ["submit", "button", "image"].includes(type))
    if (!isButton) return
    buttons.push({
      xpath: xpath(el),
      form,
      order,
      text: short(
        el.innerText || el.value || el.getAttribute("aria-label") || el.title,
        80
      ).toLowerCase(),
      submit:
        (tag === "input" && (type === "submit" || type === "image")) ||
        (tag === "button" && (type === "submit" || (!type && form !== -1))),
    })
  })

  const captchaFrame = Array.from(document.querySelectorAll("iframe")).some(
    (frame) => {
      const source = (frame.src || "") + " " + (frame.title || "")
      if (!/recaptcha|hcaptcha|turnstile|challenges\\.cloudflare|arkoselabs|funcaptcha|captcha/i.test(source)) return false
      // The "protected by reCAPTCHA" badge checks in the background and
      // asks the visitor for nothing.
      if (/size=invisible/i.test(source) || frame.closest(".grecaptcha-badge")) return false
      const rect = frame.getBoundingClientRect()
      return visible(frame) && rect.width >= 100 && rect.height >= 40
    }
  )
  const captchaImage = Array.from(
    document.querySelectorAll(
      'img[src*="captcha" i], img[alt*="captcha" i], input[name*="captcha" i], input[id*="captcha" i]'
    )
  ).some((el) => visible(el))

  const alerts = []
  document
    .querySelectorAll(
      '[role=alert], [aria-live=assertive], .error, .errors, .alert, .flash, .invalid-feedback, [class*="error-message" i], [class*="form-error" i], [class*="alert-danger" i], [class*="alert-error" i]'
    )
    .forEach((el) => {
      const text = short(el.innerText, 200)
      if (alerts.length < 3 && text.length >= 3 && visible(el) && !alerts.includes(text)) {
        alerts.push(text)
      }
    })

  const heading = Array.from(document.querySelectorAll("h1, h2")).find(visible)

  return {
    url: location.href,
    loading: document.readyState !== "complete",
    title: short(document.title, 200),
    heading: short(heading && heading.innerText, 200),
    passwords,
    hiddenPasswords,
    inputs,
    buttons,
    captcha: captchaFrame || captchaImage,
    alerts,
    text: short(document.body && document.body.innerText, 3000),
  }
})()`

// What the Log in step should fill in:
// - "password": a form with a password field (and usually a username field)
// - "username": a form that asks for the username first and for the password
//   on the next screen
export type LoginForm =
  | { kind: "password"; password: string; username?: string; submit?: string }
  | { kind: "username"; username: string; submit?: string }

const USERNAME_HINT = /user|e-?mail|login|log-in|account|ident|phone|member/
const NOT_USERNAME_HINT = /search|query|newsletter|subscribe|coupon|promo/
const SIGN_IN_WORDS = /sign.?in|log.?in|signin|login|continue|next|submit|enter/
const OTHER_BUTTON_WORDS =
  /google|facebook|apple|github|microsoft|twitter|linkedin|sso|single sign|passkey|forgot|reset|sign.?up|register|create|show|hide|cancel|back|help/
const SIGN_IN_PAGE = /sign.?in|log.?in|signin|login/i

// The button that submits the form, when one stands out. Without one the
// step presses Enter in the last field instead.
function findSubmit(snapshot: LoginPageSnapshot, form: number, after: number) {
  let best: { xpath: string; score: number } | undefined
  for (const button of snapshot.buttons) {
    if (button.form !== form) continue
    let score = 0
    if (button.submit) score += 2
    if (SIGN_IN_WORDS.test(button.text)) score += 3
    if (OTHER_BUTTON_WORDS.test(button.text)) score -= 6
    // A button above the fields is rarely the one that submits them.
    if (button.order < after) score -= 1
    if (score > 0 && (!best || score > best.score)) {
      best = { xpath: button.xpath, score }
    }
  }
  return best?.xpath
}

export function findLoginForm(snapshot: LoginPageSnapshot): LoginForm | null {
  // A field for choosing a new password belongs to a sign-up or reset form.
  const candidates = snapshot.passwords.filter(
    (field) => field.autocomplete !== "new-password"
  )
  // A sign-in form has one password field; two in a form means "choose a
  // password and repeat it".
  const password = candidates.find(
    (field) =>
      candidates.filter((other) => other.form === field.form).length === 1
  )

  if (password) {
    const before = snapshot.inputs.filter(
      (field) =>
        field.form === password.form &&
        field.order < password.order &&
        field.type !== "search" &&
        !NOT_USERNAME_HINT.test(field.hint)
    )
    const username =
      before.findLast(
        (field) =>
          /username|email/.test(field.autocomplete) ||
          field.type === "email" ||
          USERNAME_HINT.test(field.hint)
      ) ?? before.at(-1)
    return {
      kind: "password",
      password: password.xpath,
      username: username?.xpath,
      submit: findSubmit(snapshot, password.form, password.order),
    }
  }
  if (candidates.length > 0) return null

  // No password field in sight: is the page asking for the username first?
  const looksLikeSignIn =
    snapshot.hiddenPasswords > 0 ||
    SIGN_IN_PAGE.test(
      `${pathOf(snapshot.url)} ${snapshot.title} ${snapshot.heading}`
    )
  if (!looksLikeSignIn) return null
  const username = snapshot.inputs.find(
    (field) =>
      field.type !== "search" &&
      !NOT_USERNAME_HINT.test(field.hint) &&
      (/username|email/.test(field.autocomplete) ||
        field.type === "email" ||
        USERNAME_HINT.test(field.hint))
  )
  if (!username) return null
  return {
    kind: "username",
    username: username.xpath,
    submit: findSubmit(snapshot, username.form, username.order),
  }
}

const CAPTCHA_TEXT =
  /verify(ing)? (that )?you(’|')?(re| are) (a )?human|i(’|')?m not a robot|are you a robot|complete the captcha|solve the captcha|unusual traffic|checking your browser/i
const CODE_FIELD =
  /\botp\b|totp|2fa|mfa|one.?time|verification.?code|auth.?code|security.?code|passcode|\bcode\b/
const CODE_TEXT =
  /verification code|two-factor|two-step verification|2-step verification|authenticator app|authentication code|security code|one-time (code|password|passcode)|enter the (\d-digit )?code|sent (you )?a code|code we (sent|emailed|texted)/i

// Something a saved login can't get past: a CAPTCHA, or a verification code
// sent to the account's owner.
export function findChallenge(
  snapshot: LoginPageSnapshot
): "captcha" | "code" | null {
  if (snapshot.captcha || CAPTCHA_TEXT.test(snapshot.text)) return "captcha"
  const codeField = snapshot.inputs.some(
    (field) =>
      field.autocomplete.includes("one-time-code") ||
      // A page that only mentions two-factor sign-in (a settings banner, say)
      // has no box to type a code into.
      (CODE_TEXT.test(snapshot.text) &&
        (field.numeric || CODE_FIELD.test(field.hint)))
  )
  return codeField ? "code" : null
}

function pathOf(url: string) {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

// Whether two addresses are the same page, ignoring the query and the hash.
export function samePage(a: string, b: string) {
  const key = (raw: string) => {
    try {
      const url = new URL(raw)
      return `${url.origin}${url.pathname.replace(/\/+$/, "")}`.toLowerCase()
    } catch {
      return raw
    }
  }
  return key(a) === key(b)
}

// The sign-in fields the AI found on a page the rules couldn't read (see
// observeLoginForm in src/trigger/login.ts), sorted into the same shape.
export function loginFormFromActions(
  actions: { selector: string; description: string; method?: string }[]
): LoginForm | null {
  const typed = actions.filter(
    (action) => !action.method || /fill|type/i.test(action.method)
  )
  const password = typed.find((action) => /password/i.test(action.description))
  const username = typed.find(
    (action) => action !== password && !/password/i.test(action.description)
  )
  const submit = actions.find(
    (action) =>
      /click/i.test(action.method ?? "") &&
      !OTHER_BUTTON_WORDS.test(action.description.toLowerCase())
  )
  if (password) {
    return {
      kind: "password",
      password: password.selector,
      username: username?.selector,
      submit: submit?.selector,
    }
  }
  if (username) {
    return {
      kind: "username",
      username: username.selector,
      submit: submit?.selector,
    }
  }
  return null
}
