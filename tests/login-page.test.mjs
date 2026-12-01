import assert from "node:assert/strict"
import test from "node:test"

import {
  findChallenge,
  findLoginForm,
  loginFormFromActions,
  samePage,
} from "../features/logins/lib/login-page.ts"

// A page as READ_LOGIN_PAGE describes it.
function page(overrides = {}) {
  return {
    url: "https://example.com/login",
    title: "Sign in",
    heading: "",
    passwords: [],
    hiddenPasswords: 0,
    inputs: [],
    buttons: [],
    captcha: false,
    alerts: [],
    text: "",
    ...overrides,
  }
}
let order = 0
const field = (xpath, overrides = {}) => ({
  xpath,
  form: 0,
  order: order++,
  type: "text",
  hint: "",
  autocomplete: "",
  numeric: false,
  filled: false,
  ...overrides,
})
const button = (xpath, text, overrides = {}) => ({
  xpath,
  form: 0,
  order: order++,
  text,
  submit: false,
  ...overrides,
})

test("a plain sign-in form: username, password and its button", () => {
  const form = findLoginForm(
    page({
      inputs: [
        field("search", { form: 1, type: "search", hint: "search" }),
        field("user", { hint: "username" }),
      ],
      passwords: [field("pass", { type: "password" })],
      buttons: [
        button("google", "sign in with google", { submit: true }),
        button("forgot", "forgot password?"),
        button("go", "log in", { submit: true }),
        button("other-form", "search", { form: 1, submit: true }),
      ],
    })
  )
  assert.deepEqual(form, {
    kind: "password",
    username: "user",
    password: "pass",
    submit: "go",
  })
})

test("the username is the field before the password, in the same form", () => {
  const form = findLoginForm(
    page({
      inputs: [
        field("newsletter", {
          form: 2,
          type: "email",
          hint: "newsletter email",
        }),
        field("company", { hint: "company" }),
        field("email", { type: "email" }),
      ],
      passwords: [field("pass", { type: "password" })],
    })
  )
  assert.equal(form.username, "email")
  // No button stands out: the step presses Enter instead.
  assert.equal(form.submit, undefined)

  // Only the password is asked for (the site remembered the username).
  const alone = findLoginForm(
    page({ passwords: [field("pass", { type: "password" })] })
  )
  assert.deepEqual(alone, {
    kind: "password",
    password: "pass",
    username: undefined,
    submit: undefined,
  })
})

test("a sign-up form (two passwords, or a new password) is not a sign-in form", () => {
  assert.equal(
    findLoginForm(
      page({
        inputs: [field("email", { type: "email" })],
        passwords: [
          field("p1", { type: "password" }),
          field("p2", { type: "password" }),
        ],
      })
    ),
    null
  )
  assert.equal(
    findLoginForm(
      page({
        passwords: [
          field("new", { type: "password", autocomplete: "new-password" }),
        ],
      })
    ),
    null
  )
  // A sign-in form next to a sign-up form is still found.
  const both = findLoginForm(
    page({
      passwords: [
        field("signup1", { form: 1, type: "password" }),
        field("signup2", { form: 1, type: "password" }),
        field("signin", { form: 0, type: "password" }),
      ],
    })
  )
  assert.equal(both.password, "signin")
})

test("a page that asks for the username first", () => {
  const first = findLoginForm(
    page({
      url: "https://accounts.example.com/identifier",
      title: "Sign in",
      inputs: [field("email", { type: "email", autocomplete: "username" })],
      buttons: [button("next", "next")],
    })
  )
  assert.deepEqual(first, {
    kind: "username",
    username: "email",
    submit: "next",
  })

  // A signed-in page with an email box somewhere is not a sign-in page.
  assert.equal(
    findLoginForm(
      page({
        url: "https://example.com/dashboard",
        title: "Dashboard",
        inputs: [field("invite", { type: "email", hint: "invite by email" })],
      })
    ),
    null
  )
  assert.equal(findLoginForm(page({ url: "https://example.com/app" })), null)
})

test("CAPTCHAs and verification codes are told apart from a signed-in page", () => {
  assert.equal(findChallenge(page({ captcha: true })), "captcha")
  assert.equal(
    findChallenge(
      page({ text: "Verify you are human by completing the action below." })
    ),
    "captcha"
  )
  assert.equal(
    findChallenge(
      page({
        text: "Enter the verification code we sent to your phone",
        inputs: [field("code", { numeric: true })],
      })
    ),
    "code"
  )
  assert.equal(
    findChallenge(
      page({ inputs: [field("otp", { autocomplete: "one-time-code" })] })
    ),
    "code"
  )
  // A dashboard that only mentions two-factor sign-in has no code box.
  assert.equal(
    findChallenge(
      page({
        text: "Protect your account: turn on two-factor authentication.",
        inputs: [field("search", { type: "search", hint: "search" })],
      })
    ),
    null
  )
  assert.equal(findChallenge(page({ text: "Welcome back, Ada" })), null)
})

test("two addresses are the same page whatever their query or slash", () => {
  assert.equal(
    samePage(
      "https://Example.com/login/",
      "https://example.com/login?next=%2F"
    ),
    true
  )
  assert.equal(
    samePage("https://example.com/login", "https://example.com/secure"),
    false
  )
  assert.equal(
    samePage("https://example.com/login", "https://app.example.com/login"),
    false
  )
})

test("fields the AI found are sorted into a form", () => {
  assert.deepEqual(
    loginFormFromActions([
      {
        selector: "xpath=/u",
        description: "Email address input",
        method: "fill",
      },
      { selector: "xpath=/p", description: "Password input", method: "fill" },
      {
        selector: "xpath=/g",
        description: "Sign in with Google",
        method: "click",
      },
      { selector: "xpath=/s", description: "Sign in button", method: "click" },
    ]),
    {
      kind: "password",
      username: "xpath=/u",
      password: "xpath=/p",
      submit: "xpath=/s",
    }
  )
  assert.deepEqual(
    loginFormFromActions([
      { selector: "xpath=/u", description: "Username field", method: "fill" },
    ]),
    { kind: "username", username: "xpath=/u", submit: undefined }
  )
  assert.equal(
    loginFormFromActions([
      { selector: "xpath=/s", description: "Menu button", method: "click" },
    ]),
    null
  )
})
