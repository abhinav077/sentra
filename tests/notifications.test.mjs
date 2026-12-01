import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import test from "node:test"

import {
  buildRunMessage,
  isNotifyOn,
  isSlackWebhookUrl,
  maskSlackWebhook,
  parseRecipients,
  postToSlack,
  shouldNotify,
} from "../features/workflows/lib/notifications.ts"

test("notifications go out for failures, for every run, or never", () => {
  assert.equal(shouldNotify("never", "failed"), false)
  assert.equal(shouldNotify("never", "completed"), false)
  assert.equal(shouldNotify("failure", "failed"), true)
  assert.equal(shouldNotify("failure", "completed"), false)
  assert.equal(shouldNotify("always", "failed"), true)
  assert.equal(shouldNotify("always", "completed"), true)

  assert.equal(isNotifyOn("failure"), true)
  assert.equal(isNotifyOn("sometimes"), false)
  assert.equal(isNotifyOn(undefined), false)
})

test("email recipients are split, checked and de-duplicated", () => {
  assert.deepEqual(parseRecipients(""), { ok: true, emails: [] })
  assert.deepEqual(parseRecipients(undefined), { ok: true, emails: [] })
  assert.deepEqual(
    parseRecipients(
      " a@example.com, b@example.co.in ;A@Example.com\n c@x.io ,"
    ),
    { ok: true, emails: ["a@example.com", "b@example.co.in", "c@x.io"] }
  )

  for (const bad of [
    "not-an-email",
    "a@example",
    "a b@example.com",
    "a@@example.com",
    "Name <a@example.com>",
    "@example.com",
  ]) {
    const result = parseRecipients(`ok@example.com, ${bad}`)
    assert.equal(result.ok, false, bad)
    assert.match(result.message, /isn't a valid email address/)
  }

  const many = Array.from({ length: 11 }, (_, i) => `p${i}@example.com`)
  assert.match(parseRecipients(many.join(",")).message, /at most 10/)
})

test("only Slack's own webhook host is accepted", () => {
  const real = "https://hooks.slack.com/services/T000/B000/abcdEFGH1234"
  assert.equal(isSlackWebhookUrl(real), true)
  for (const bad of [
    "",
    "hooks.slack.com/services/T000/B000/abcd",
    "http://hooks.slack.com/services/T000/B000/abcd",
    "https://hooks.slack.com",
    "https://hooks.slack.com/",
    "https://hooks.slack.com.evil.example/services/T/B/x",
    "https://evil.example/hooks.slack.com/services/T/B/x",
    "https://hooks.slack.com@evil.example/services/T/B/x",
    "https://user:pass@hooks.slack.com/services/T/B/x",
    "https://hooks.slack.com:8443/services/T/B/x",
    "https://slack.com/services/T/B/x",
    "http://127.0.0.1:3000/services/T/B/x",
    "javascript:alert(1)",
    `https://hooks.slack.com/services/${"x".repeat(600)}`,
  ]) {
    assert.equal(isSlackWebhookUrl(bad), false, bad)
  }

  // The hint shows the end of the URL and nothing else of the secret.
  assert.equal(maskSlackWebhook(real), "hooks.slack.com/…1234")
  assert.doesNotMatch(maskSlackWebhook(real), /T000|B000|abcdEFGH/)
})

const report = {
  workflowName: "Daily prices",
  status: "failed",
  failedStep: "Extract 1",
  error: "Timed out after 60s",
  durationMs: 72_300,
  trigger: "schedule",
  url: "https://sentra.example/workflows/wf_1",
}

test("a failed run's message names the step, the error, the time, the trigger and the link", () => {
  const { subject, text, slackText } = buildRunMessage(report)
  assert.equal(subject, "Workflow failed: Daily prices")
  assert.equal(
    text,
    [
      'Your workflow "Daily prices" failed.',
      "",
      "Failed step: Extract 1",
      "Error: Timed out after 60s",
      "Took: 1m 12.3s",
      "Started: by its schedule",
      "",
      "Open the workflow: https://sentra.example/workflows/wf_1",
    ].join("\n")
  )
  assert.equal(
    slackText,
    [
      ":x: *Workflow failed: Daily prices*",
      "*Failed step:* Extract 1",
      "*Error:* Timed out after 60s",
      "Took 1m 12.3s · started by its schedule",
      "<https://sentra.example/workflows/wf_1|Open the workflow>",
    ].join("\n")
  )
})

test("a successful run's message leaves out the failure lines", () => {
  const { subject, text, slackText } = buildRunMessage({
    ...report,
    status: "completed",
    // Left over from somewhere: a finished run has no error to show.
    error: "ignored",
    failedStep: "ignored",
    trigger: "webhook",
    durationMs: 950,
  })
  assert.equal(subject, "Workflow finished: Daily prices")
  assert.match(text, /^Your workflow "Daily prices" finished successfully\./)
  assert.match(text, /Took: 950ms\nStarted: by a webhook call/)
  assert.doesNotMatch(text, /ignored|Error|Failed step/)
  assert.match(
    slackText,
    /^:white_check_mark: \*Workflow finished: Daily prices\*/
  )
  assert.doesNotMatch(slackText, /ignored/)

  assert.match(
    buildRunMessage({ ...report, trigger: "manual" }).text,
    /Started: by hand/
  )
})

test("odd names and long errors are made safe for an email and for Slack", () => {
  const { subject, text, slackText } = buildRunMessage({
    ...report,
    workflowName: "  <b>Prices</b> & more  ",
    failedStep: "Get <prices>",
    error: `Element not found: <div class="a"> & ${"x".repeat(2000)}`,
  })
  assert.equal(subject, "Workflow failed: <b>Prices</b> & more")
  // Slack markup characters are escaped; the link is the only real one.
  assert.match(slackText, /&lt;b&gt;Prices&lt;\/b&gt; &amp; more/)
  assert.match(slackText, /\*Failed step:\* Get &lt;prices&gt;/)
  assert.equal(slackText.match(/<[^>]*>/g).length, 1)
  // The error is cut to a readable length.
  assert.ok(text.length < 1000)
  assert.match(text, /…\nTook:/)

  // A run that failed before any step did, and a workflow without a name.
  const bare = buildRunMessage({
    ...report,
    workflowName: "",
    failedStep: undefined,
    error: undefined,
    durationMs: -5,
  })
  assert.equal(bare.subject, "Workflow failed: Untitled workflow")
  assert.match(bare.text, /Error: The run failed\.\nTook: 0ms/)
  assert.doesNotMatch(bare.text, /Failed step/)
})

// A local stand-in for Slack that records what it was sent.
async function withSlack(handler, run) {
  const requests = []
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      requests.push({
        method: request.method,
        url: request.url,
        contentType: request.headers["content-type"],
        body,
      })
      handler(request, response)
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await run(base, requests)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test("a Slack message is posted as JSON to the webhook", async () => {
  await withSlack(
    (_request, response) => response.end("ok"),
    async (base, requests) => {
      const { slackText } = buildRunMessage(report)
      const result = await postToSlack(
        `${base}/services/T000/B000/secret`,
        slackText
      )
      assert.deepEqual(result, { ok: true })
      assert.equal(requests.length, 1)
      assert.equal(requests[0].method, "POST")
      assert.equal(requests[0].url, "/services/T000/B000/secret")
      assert.equal(requests[0].contentType, "application/json")
      assert.deepEqual(JSON.parse(requests[0].body), { text: slackText })
    }
  )
})

test("a Slack failure is reported, never thrown", async () => {
  // Slack's answer for a webhook that was removed.
  await withSlack(
    (_request, response) => {
      response.statusCode = 404
      response.end("no_service")
    },
    async (base) => {
      assert.deepEqual(await postToSlack(`${base}/services/gone`, "hi"), {
        ok: false,
        message: "Slack answered 404: no_service",
      })
    }
  )

  // A redirect isn't followed to wherever it points.
  await withSlack(
    (_request, response) => {
      response.statusCode = 302
      response.setHeader("Location", "http://127.0.0.1:9/elsewhere")
      response.end()
    },
    async (base, requests) => {
      const result = await postToSlack(`${base}/services/moved`, "hi")
      assert.equal(result.ok, false)
      assert.equal(requests.length, 1)
    }
  )

  // Nothing is listening, and a sender that throws.
  const refused = await postToSlack("http://127.0.0.1:9/services/x", "hi")
  assert.equal(refused.ok, false)
  assert.ok(refused.message.length > 0)
  const thrown = await postToSlack("https://hooks.slack.com/x", "hi", () => {
    throw new Error("network down")
  })
  assert.deepEqual(thrown, { ok: false, message: "network down" })
})

test("the run task's notifier can't fail a run and never sends the webhook URL to the browser", async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8")
  const notify = await read("../src/trigger/notify.ts")
  // Everything notifyRunFinished does is inside one try/catch.
  assert.match(
    notify,
    /export async function notifyRunFinished\(run: FinishedRun\): Promise<void> \{\s*try \{[\s\S]*?\} catch \(error\) \{[\s\S]*?\}\s*\}\s*$/
  )
  // A missing key is logged and skipped, not thrown.
  assert.match(
    notify,
    /if \(!apiKey\) \{\s*logger\.warn\([\s\S]*?return "skipped"/
  )
  // The saved URL is checked again right before it is called.
  assert.match(
    notify,
    /isSlackWebhookUrl\(workflow\.slackWebhook\)\) \{\s*const posted = await postToSlack\(/
  )

  const store = await read("../features/workflows/notification-store.ts")
  assert.match(store, /slackWebhook = encryptSecret\(url\)/)
  // The browser's view is built by toView, which only carries the hint.
  const view = store.match(/function toView\([\s\S]*?\n\}/)[0]
  assert.match(
    view,
    /slackWebhookHint: slack \? maskSlackWebhook\(slack\) : null/
  )
  assert.doesNotMatch(view, /slackWebhook:/)
  assert.match(store, /return \{ ok: true, settings: toView\(settings\) \}/)
})
