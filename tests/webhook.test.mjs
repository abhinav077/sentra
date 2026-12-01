import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import test from "node:test"

import {
  looksLikeWebhookToken,
  parseWebhookBody,
  webhookCurl,
  webhookPath,
} from "../features/workflows/lib/webhook.ts"

const input = (name, defaultValue = "", required = false) => ({
  name,
  defaultValue,
  required,
})

test("a webhook body is nothing or a JSON object", () => {
  assert.deepEqual(parseWebhookBody(""), { ok: true, values: {} })
  assert.deepEqual(parseWebhookBody("  \n"), { ok: true, values: {} })
  assert.deepEqual(parseWebhookBody('{"term":"boots","limit":5}'), {
    ok: true,
    values: { term: "boots", limit: 5 },
  })

  assert.match(parseWebhookBody("{term: boots}").message, /isn't valid JSON/)
  for (const notAnObject of ['["boots"]', '"boots"', "5", "null", "true"]) {
    const result = parseWebhookBody(notAnObject)
    assert.equal(result.ok, false)
    assert.match(result.message, /JSON object/)
  }
})

test("webhook tokens are URL-safe text of a sensible length", () => {
  assert.equal(webhookPath("abc"), "/api/hooks/abc")
  assert.equal(looksLikeWebhookToken("q7Jr0mB8vX_2k-TnL5wZc1YhD3fGs9Ae"), true)
  assert.equal(looksLikeWebhookToken("short"), false)
  assert.equal(looksLikeWebhookToken("has space in the token value"), false)
  assert.equal(looksLikeWebhookToken("x".repeat(500)), false)
  assert.equal(looksLikeWebhookToken("../../etc/passwd-and-more"), false)
})

test("the curl example includes the workflow's inputs and survives a shell", () => {
  const url = "https://sentra.example/api/hooks/tok_123"
  assert.equal(webhookCurl(url, []), `curl -X POST '${url}'`)

  const example = webhookCurl(url, [
    input("search_term", "kid's shoes", true),
    input("city"),
  ])
  assert.equal(
    example,
    [
      `curl -X POST '${url}' \\`,
      `  -H 'Content-Type: application/json' \\`,
      `  -d '{"search_term":"kid'\\''s shoes","city":"..."}'`,
    ].join("\n")
  )

  // Run the quoting through a real shell: the body must arrive as that JSON.
  const body = example.split("-d ")[1]
  const printed = execFileSync("sh", ["-c", `printf %s ${body}`]).toString()
  assert.deepEqual(JSON.parse(printed), {
    search_term: "kid's shoes",
    city: "...",
  })
})

test("the webhook route checks the token, the body, the graph and the plan in order", async () => {
  const route = await readFile(
    new URL("../app/api/hooks/[token]/route.ts", import.meta.url),
    "utf8"
  )
  // Nothing about the request is looked at before the token is known.
  assert.match(
    route,
    /export async function POST\([\s\S]*?getWorkflowByWebhookToken\(token\)[\s\S]*?reply\(404[\s\S]*?rateLimit\("webhook"[\s\S]*?reply\(\s*429[\s\S]*?readBody\(request\)[\s\S]*?reply\(413[\s\S]*?reply\(400[\s\S]*?validateWorkflow\(graph\)[\s\S]*?reply\(422[\s\S]*?inputsForRun\(graph, body\.values\)[\s\S]*?startWorkflowRun\(\{[\s\S]*?trigger: "webhook"[\s\S]*?reply\(429[\s\S]*?reply\(202, \{ runId: started\.runId \}\)/
  )
  // The route is public, so it must not read a Clerk session.
  assert.doesNotMatch(route, /@clerk/)
})
