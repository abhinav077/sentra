import assert from "node:assert/strict"
import test from "node:test"

import {
  checkDiscordWebhookUrl,
  checkSlackWebhookUrl,
  sendDiscordMessage,
  sendSlackMessage,
  splitMessage,
} from "../src/trigger/messaging.ts"
import { classifyError, StepInputError } from "../src/trigger/retry.ts"

const SLACK = "https://hooks.slack.com/services/T000/B000/abcdef"
const DISCORD = "https://discord.com/api/webhooks/123456/token-abc"

// A stand-in for fetch that records what was posted and answers in turn.
function fakeFetch(...answers) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), init })
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return new Response(answer.body ?? "", { status: answer.status ?? 200 })
  }
  return { fetch, calls }
}

test("only real Slack and Discord webhook URLs are accepted", () => {
  assert.equal(checkSlackWebhookUrl(` ${SLACK} `).hostname, "hooks.slack.com")
  assert.ok(checkSlackWebhookUrl("https://hooks.slack.com/triggers/T0/1/abc"))
  for (const url of [
    "http://hooks.slack.com/services/T/B/x",
    "https://hooks.slack.com.evil.test/services/T/B/x",
    "https://evil.test/hooks.slack.com/services/T/B/x",
    "https://slack.com/services/T/B/x",
    "https://169.254.169.254/",
    "hooks.slack.com/services/T/B/x",
    "",
  ]) {
    assert.throws(() => checkSlackWebhookUrl(url), StepInputError, url)
  }

  assert.ok(checkDiscordWebhookUrl(DISCORD))
  assert.ok(checkDiscordWebhookUrl("https://discordapp.com/api/webhooks/1/tok"))
  assert.ok(
    checkDiscordWebhookUrl("https://canary.discord.com/api/v10/webhooks/1/tok")
  )
  for (const url of [
    "http://discord.com/api/webhooks/1/tok",
    "https://discord.com/api/users/@me",
    "https://discord.com/api/webhooks/1",
    "https://discord.com.evil.test/api/webhooks/1/tok",
    "https://evil.test/api/webhooks/1/tok",
    "https://localhost/api/webhooks/1/tok",
  ]) {
    assert.throws(() => checkDiscordWebhookUrl(url), StepInputError, url)
  }
})

test("long messages are split at line breaks, up to a number of parts", () => {
  assert.deepEqual(splitMessage("  hello  ", 10, 3), ["hello"])
  assert.deepEqual(splitMessage("", 10, 3), [])
  assert.deepEqual(splitMessage("aaaa bbbb\ncccc dddd", 10, 3), [
    "aaaa bbbb",
    "cccc dddd",
  ])
  // No good place to cut: cut at the limit.
  assert.deepEqual(splitMessage("x".repeat(25), 10, 3), [
    "x".repeat(10),
    "x".repeat(10),
    "x".repeat(5),
  ])
  const capped = splitMessage("y".repeat(500), 100, 2)
  assert.equal(capped.length, 2)
  assert.ok(capped.every((part) => part.length <= 100))
  assert.match(capped[1], /… \(shortened\)$/)
})

test("a Slack message is posted as JSON to the webhook", async () => {
  const { fetch, calls } = fakeFetch({ body: "ok" })
  const result = await sendSlackMessage({
    webhookUrl: SLACK,
    message: "Prices changed\n- A: 5",
    timeoutMs: 1000,
    fetch,
  })
  assert.deepEqual(result, { ok: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, SLACK)
  assert.deepEqual(calls[0].body, { text: "Prices changed\n- A: 5" })
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.redirect, "error")
})

test("Slack's error text is what the step fails with", async () => {
  const gone = fakeFetch({ status: 404, body: "no_service" })
  await assert.rejects(
    sendSlackMessage({
      webhookUrl: SLACK,
      message: "hi",
      timeoutMs: 1000,
      fetch: gone.fetch,
    }),
    (error) => {
      assert.ok(error instanceof StepInputError)
      assert.match(
        error.message,
        /Slack refused the message \(404\): no_service/
      )
      assert.match(error.message, /Check that the webhook URL/)
      return true
    }
  )
  // A busy Slack may answer next time, so that one isn't final.
  const busy = fakeFetch({ status: 503, body: "upstream" })
  await assert.rejects(
    sendSlackMessage({
      webhookUrl: SLACK,
      message: "hi",
      timeoutMs: 1000,
      fetch: busy.fetch,
    }),
    (error) => !(error instanceof StepInputError) && /503/.test(error.message)
  )
  const offline = fakeFetch(new TypeError("fetch failed"))
  await assert.rejects(
    sendSlackMessage({
      webhookUrl: SLACK,
      message: "hi",
      timeoutMs: 1000,
      fetch: offline.fetch,
    }),
    /Could not reach Slack: fetch failed/
  )
  // Nothing is posted to a URL that isn't Slack's.
  const never = fakeFetch({ body: "ok" })
  await assert.rejects(
    sendSlackMessage({
      webhookUrl: "https://example.com/hook",
      message: "hi",
      timeoutMs: 1000,
      fetch: never.fetch,
    }),
    /isn't a Slack webhook URL/
  )
  assert.equal(never.calls.length, 0)
})

test("a Discord message waits for the answer and can't ping everyone", async () => {
  const { fetch, calls } = fakeFetch({ body: '{"id":"1"}' })
  await sendDiscordMessage({
    webhookUrl: `${DISCORD}?thread_id=42`,
    message: "@everyone sale!",
    timeoutMs: 1000,
    fetch,
  })
  assert.equal(calls[0].url, `${DISCORD}?thread_id=42&wait=true`)
  assert.deepEqual(calls[0].body, {
    content: "@everyone sale!",
    allowed_mentions: { parse: [] },
  })
})

test("a long Discord message goes out in parts of 2,000 characters", async () => {
  const { fetch, calls } = fakeFetch({ body: "{}" })
  const lines = Array.from({ length: 300 }, (_, i) => `line number ${i}`)
  await sendDiscordMessage({
    webhookUrl: DISCORD,
    message: lines.join("\n"),
    timeoutMs: 1000,
    fetch,
  })
  assert.equal(calls.length, 3)
  assert.ok(calls.every((call) => call.body.content.length <= 2000))
  assert.equal(
    calls.map((call) => call.body.content).join("\n"),
    lines.join("\n")
  )
})

test("Discord's error message is what the step fails with", async () => {
  const unknown = fakeFetch({
    status: 404,
    body: '{"message":"Unknown Webhook","code":10015}',
  })
  await assert.rejects(
    sendDiscordMessage({
      webhookUrl: DISCORD,
      message: "hi",
      timeoutMs: 1000,
      fetch: unknown.fetch,
    }),
    (error) => {
      assert.ok(error instanceof StepInputError)
      assert.match(
        error.message,
        /Discord refused the message \(404\): Unknown Webhook/
      )
      return true
    }
  )

  // A rate limit is tried again after the time Discord asks for.
  const limited = fakeFetch({
    status: 429,
    body: '{"message":"You are being rate limited.","retry_after":2.5}',
  })
  await assert.rejects(
    sendDiscordMessage({
      webhookUrl: DISCORD,
      message: "hi",
      timeoutMs: 1000,
      fetch: limited.fetch,
    }),
    (error) => {
      assert.equal(classifyError(error), "rate-limit")
      assert.match(error.message, /Retry after 2\.5s/)
      return true
    }
  )

  // Once part of a message is out, a failure is final: a retry would post
  // the first part twice.
  const halfway = fakeFetch({ body: "{}" }, { status: 500, body: "oops" })
  await assert.rejects(
    sendDiscordMessage({
      webhookUrl: DISCORD,
      message: "z".repeat(4500),
      timeoutMs: 1000,
      fetch: halfway.fetch,
    }),
    (error) => {
      assert.ok(error instanceof StepInputError)
      assert.match(error.message, /1 of 3 parts of the message were sent/)
      return true
    }
  )
})
