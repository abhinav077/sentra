import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"

import {
  clientIp,
  handleIds,
  HIDDEN_TEXT,
  highlightStepId,
  isShareToken,
  redactGraph,
  redactRun,
  scrubSecrets,
  secretValues,
} from "../features/share/lib.ts"
import { nodeRegistry } from "../features/workflows/nodes/nodes-registery.ts"

const WEBHOOK = "https://hooks.example.com/services/T000/B000/s3cr3tKey"
const API_KEY = "sk_live_51Habcdefghijklmnop"

// A registry with the kinds of field a share must hide.
const catalog = {
  start: { fields: [] },
  "open-url": { fields: [{ key: "url" }] },
  slack: {
    fields: [{ key: "webhook", secret: true }, { key: "message" }],
  },
  http: {
    fields: [{ key: "url" }, { key: "headers", secret: true }, { key: "body" }],
  },
  login: { fields: [{ key: "login", input: "login" }, { key: "note" }] },
}

const node = (id, type, title, values = {}, extra = {}) => ({
  id,
  type: "step",
  position: { x: 10, y: 20 },
  data: { type, kind: type === "start" ? "trigger" : "action", title, values },
  ...extra,
})

const graph = () => ({
  nodes: [
    node("start", "start", "Start", { leftover: "from an older version" }),
    node("open", "open-url", "Open", { url: "https://example.com" }),
    node(
      "notify",
      "slack",
      "Notify",
      { webhook: WEBHOOK, message: "Done: {{Open.title}}" },
      { selected: true, measured: { width: 260, height: 90 } }
    ),
    node("call", "http", "Call the API", {
      url: "https://api.example.com/v1/items",
      headers: `Authorization: Bearer ${API_KEY}\nAccept: application/json`,
      body: `{"key":"${API_KEY}"}`,
      internalNote: "not a field",
    }),
    node("sign-in", "login", "Sign in", {
      login: "6a0f7a56-52a3-4a52-9e33-1c1a52b6d001",
      note: "",
    }),
    node("mystery", "no-such-type", "Mystery", { anything: "at all" }),
  ],
  edges: [
    { id: "e1", source: "start", target: "open", type: "workflow" },
    {
      id: "e2",
      source: "open",
      target: "notify",
      sourceHandle: "true",
      targetHandle: null,
      type: "workflow",
      selected: true,
    },
    { id: "e3", source: "open", target: "call", sourceHandle: "false" },
    { id: "e4", source: "open", target: "gone" },
  ],
})

test("secret fields, saved logins and undeclared values never leave the server", () => {
  const shared = redactGraph(graph(), catalog)
  const byId = Object.fromEntries(shared.nodes.map((n) => [n.id, n.data]))

  assert.deepEqual(byId.start.values, {})
  assert.deepEqual(byId.open.values, { url: "https://example.com" })

  assert.deepEqual(byId.notify.values, { message: "Done: {{Open.title}}" })
  assert.deepEqual(byId.notify.hidden, ["webhook"])

  assert.deepEqual(Object.keys(byId.call.values).sort(), ["body", "url"])
  assert.deepEqual(byId.call.hidden, ["headers"])

  // The saved login's ID is hidden; an empty field isn't reported as hidden.
  assert.deepEqual(byId["sign-in"].values, {})
  assert.deepEqual(byId["sign-in"].hidden, ["login"])

  // A step type the registry doesn't know keeps nothing.
  assert.deepEqual(byId.mystery.values, {})
  assert.deepEqual(byId.mystery.hidden, [])

  const sent = JSON.stringify(shared)
  for (const secret of [WEBHOOK, API_KEY, "6a0f7a56", "internalNote"]) {
    assert.equal(sent.includes(secret), false, secret)
  }
  assert.equal(sent.includes("leftover"), false)
  assert.equal(sent.includes("anything"), false)
})

test("a secret repeated in an ordinary field is removed there too", () => {
  const shared = redactGraph(graph(), catalog)
  const call = shared.nodes.find((n) => n.id === "call")
  assert.equal(call.data.values.body, `{"key":"${HIDDEN_TEXT}"}`)
})

test("only the shape the page needs is sent: no UI state, no dangling edges", () => {
  const shared = redactGraph(graph(), catalog)

  for (const item of shared.nodes) {
    assert.deepEqual(Object.keys(item), ["id", "type", "position", "data"])
    assert.deepEqual(Object.keys(item.data), [
      "type",
      "kind",
      "title",
      "values",
      "hidden",
    ])
  }
  assert.deepEqual(shared.nodes[0].position, { x: 10, y: 20 })
  assert.deepEqual(shared.edges, [
    { id: "e1", source: "start", target: "open" },
    { id: "e2", source: "open", target: "notify", sourceHandle: "true" },
    { id: "e3", source: "open", target: "call", sourceHandle: "false" },
  ])
})

test("every field the real registry marks secret is hidden", () => {
  const all = {
    nodes: Object.entries(nodeRegistry).map(([type, def], index) =>
      node(
        `n${index}`,
        type,
        def.label,
        Object.fromEntries(
          def.fields.map((field) => [
            field.key,
            `value of ${type}.${field.key}`,
          ])
        )
      )
    ),
    edges: [],
  }
  const shared = redactGraph(all, nodeRegistry)

  for (const item of shared.nodes) {
    const def = nodeRegistry[item.data.type]
    for (const field of def.fields) {
      const isPrivate = field.secret === true || field.input === "login"
      assert.equal(
        field.key in item.data.values,
        !isPrivate,
        `${item.data.type}.${field.key}`
      )
      assert.equal(
        item.data.hidden.includes(field.key),
        isPrivate,
        `${item.data.type}.${field.key}`
      )
    }
  }
})

test("the secrets of a graph are found whole and in parts", () => {
  const secrets = secretValues(graph(), catalog)

  assert.ok(secrets.includes(WEBHOOK))
  assert.ok(secrets.includes(API_KEY), "the token inside a header")
  assert.ok(secrets.includes(`Bearer ${API_KEY}`))
  // Headers that are never credentials stay readable in outputs.
  assert.equal(secrets.includes("application/json"), false)
  // Longest first, so a secret containing another is replaced whole.
  assert.deepEqual(
    secrets,
    [...secrets].sort((a, b) => b.length - a.length)
  )
  // Not secrets: ordinary fields, short strings, references to other steps.
  assert.equal(secrets.includes("https://example.com"), false)
  assert.equal(
    secrets.some((secret) => secret.length < 8),
    false
  )

  const referenced = {
    nodes: [node("n", "slack", "Notify", { webhook: "{{Start.webhook}}" })],
    edges: [],
  }
  assert.deepEqual(secretValues(referenced, catalog), [])

  const json = {
    nodes: [
      node("n", "http", "Call", {
        url: "https://api.example.com",
        headers: JSON.stringify({ "X-Api-Key": "key-0123456789", n: 5 }),
      }),
    ],
    edges: [],
  }
  assert.ok(secretValues(json, catalog).includes("key-0123456789"))
})

test("secrets are scrubbed from any depth of a value", () => {
  const secrets = [WEBHOOK, API_KEY]
  assert.deepEqual(
    scrubSecrets(
      {
        message: `POST ${WEBHOOK} failed`,
        rows: [{ key: API_KEY, n: 3, ok: true, none: null }],
      },
      secrets
    ),
    {
      message: `POST ${HIDDEN_TEXT} failed`,
      rows: [{ key: HIDDEN_TEXT, n: 3, ok: true, none: null }],
    }
  )
  assert.equal(scrubSecrets(undefined, secrets), undefined)
  const untouched = { a: WEBHOOK }
  assert.equal(scrubSecrets(untouched, []), untouched)
})

const run = () => ({
  id: "run_123",
  orgId: "org_secret",
  workflowId: "wf",
  triggeredBy: "user_secret",
  status: "failed",
  error: `Step "Notify" failed: POST ${WEBHOOK} returned 404`,
  startedAt: new Date("2026-12-01T10:00:00Z"),
  browserSessionId: "session_secret",
  inputs: { token: "input-secret" },
  costUsd: 0.5,
  state: {
    order: ["start", "open", "notify", "call", "ghost"],
    browser: { provider: "browserbase", sessionId: "session_secret" },
    usage: { inputTokens: 10, outputTokens: 20 },
    browserSeconds: 12,
    costUsd: 0.5,
    steps: {
      start: { status: "success", durationMs: 1, output: { startedAt: "x" } },
      open: {
        status: "success",
        startedAt: "2026-12-01T10:00:01Z",
        durationMs: 1500,
        output: { url: "https://example.com", title: "Example" },
        usage: { inputTokens: 10, outputTokens: 20 },
        hasScreenshot: true,
        cache: "hit",
      },
      notify: {
        status: "failed",
        durationMs: 300,
        error: `POST ${WEBHOOK} returned 404`,
        retries: [
          { error: `POST ${WEBHOOK} timed out`, durationMs: 100 },
          { error: "again", durationMs: 100 },
        ],
      },
      call: { status: "skipped" },
    },
  },
})

test("a shared run carries results only: no IDs, tokens, costs or secrets", () => {
  const shared = redactRun(run(), true, secretValues(graph(), catalog))

  assert.deepEqual(Object.keys(shared).sort(), [
    "durationMs",
    "error",
    "hasReplay",
    "order",
    "startedAt",
    "status",
    "steps",
  ])
  assert.equal(shared.status, "failed")
  assert.equal(shared.startedAt, "2026-12-01T10:00:00.000Z")
  assert.equal(shared.durationMs, 1801)
  assert.equal(shared.hasReplay, true)
  // A step listed in the order without a result is dropped.
  assert.deepEqual(shared.order, ["start", "open", "notify", "call"])

  assert.deepEqual(shared.steps.open, {
    status: "success",
    durationMs: 1500,
    output: { url: "https://example.com", title: "Example" },
    error: undefined,
    hasScreenshot: true,
    cache: "hit",
    retries: 0,
  })
  assert.equal(shared.steps.notify.error, `POST ${HIDDEN_TEXT} returned 404`)
  assert.equal(shared.steps.notify.retries, 2)
  assert.equal(shared.steps.call.hasScreenshot, false)
  assert.equal(
    shared.error,
    `Step "Notify" failed: POST ${HIDDEN_TEXT} returned 404`
  )

  const sent = JSON.stringify(shared)
  for (const secret of [
    "org_secret",
    "user_secret",
    "session_secret",
    "input-secret",
    "run_123",
    "inputTokens",
    "costUsd",
    "browserSeconds",
    WEBHOOK,
  ]) {
    assert.equal(sent.includes(secret), false, secret)
  }
})

test("a run without saved state or error still becomes a valid shared run", () => {
  const shared = redactRun(
    { status: "completed", startedAt: "2026-12-01T10:00:00Z", state: null },
    false
  )
  assert.deepEqual(shared, {
    status: "completed",
    startedAt: "2026-12-01T10:00:00.000Z",
    durationMs: 0,
    order: [],
    steps: {},
    hasReplay: false,
  })
  // The run-level error is only for failed runs.
  assert.equal(
    "error" in redactRun({ ...run(), status: "completed" }, false, []),
    false
  )
})

test("only strings shaped like a share token reach the database", () => {
  assert.ok(isShareToken("q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6"))
  assert.ok(isShareToken("abc-DEF_123456789012345"))
  for (const bad of [
    "",
    "short",
    "x".repeat(65),
    "has space 1234567890123456",
    "../../../etc/passwd/aaaaaaaa",
    "token%2F123456789012345678",
    undefined,
    null,
    42,
  ]) {
    assert.equal(isShareToken(bad), false, String(bad))
  }
})

test("the step shown first is the failed one, else the last that finished", () => {
  const steps = (statuses) => ({
    order: Object.keys(statuses),
    steps: Object.fromEntries(
      Object.entries(statuses).map(([id, status]) => [id, { status }])
    ),
  })
  assert.equal(
    highlightStepId(steps({ a: "success", b: "failed", c: "skipped" })),
    "b"
  )
  assert.equal(
    highlightStepId(steps({ a: "success", b: "success", c: "success" })),
    "c"
  )
  assert.equal(highlightStepId(steps({ a: "success" })), "a")
  assert.equal(highlightStepId(steps({ a: "stopped" })), undefined)
  assert.equal(highlightStepId({ order: [], steps: {} }), undefined)
})

test("the visitor's address comes from the proxy headers", () => {
  const headers = (values) => new Headers(values)
  assert.equal(
    clientIp(headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })),
    "203.0.113.7"
  )
  assert.equal(
    clientIp(headers({ "x-real-ip": " 198.51.100.4 " })),
    "198.51.100.4"
  )
  assert.equal(clientIp(headers({})), "unknown")
})

test("a step gets a handle for every named handle its edges use", () => {
  const { edges } = redactGraph(graph(), catalog)
  assert.deepEqual(handleIds(edges, "open", "source"), ["true", "false"])
  assert.deepEqual(handleIds(edges, "open", "target"), [])
  assert.deepEqual(handleIds(edges, "start", "source"), [])
  assert.deepEqual(
    handleIds(
      [
        { id: "a", source: "x", target: "y", sourceHandle: "each" },
        { id: "b", source: "x", target: "z", sourceHandle: "each" },
        { id: "c", source: "x", target: "y", targetHandle: "in" },
      ],
      "x",
      "source"
    ),
    ["each"]
  )
})

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8")

test("the public page is found by its token only and isn't indexed", async () => {
  const page = await read("app/share/[token]/page.tsx")

  assert.match(page, /robots: \{ index: false, follow: false \}/)
  assert.match(page, /referrer: "no-referrer"/)
  assert.match(page, /rateLimit\("share", clientIp\(await headers\(\)\)\)/)
  assert.match(page, /if \(!shared\) notFound\(\)/)
  assert.match(page, /Built with/)
  // No session: nothing here may depend on who is signed in.
  assert.doesNotMatch(page, /@clerk/)
})

test("the read-only canvas has no Liveblocks room and can't be edited", async () => {
  const flow = await read("features/share/components/share-flow.tsx")

  assert.doesNotMatch(flow, /from "@liveblocks/)
  assert.doesNotMatch(flow, /step-nodes|run-context/)
  for (const prop of [
    "nodesDraggable={false}",
    "nodesConnectable={false}",
    "elementsSelectable={false}",
  ]) {
    assert.ok(flow.includes(prop), prop)
  }
  // The default source handle is rendered before the named ones.
  assert.match(
    flow,
    /<Handle\s+type="source"[\s\S]*?\{sources\.map\(\(id, index\) => \(\s*<Handle\s+key=\{id\}\s+id=\{id\}\s+type="source"/
  )
})

test("every public share route is rate limited and resolves the run from the token", async () => {
  const root = new URL("../app/api/share/[token]/", import.meta.url)
  const files = (await readdir(root, { recursive: true })).filter((file) =>
    file.endsWith("route.ts")
  )
  assert.equal(files.length, 3)

  for (const file of files) {
    const route = await readFile(new URL(file, root), "utf8")
    assert.match(
      route,
      /const limited = await limitShareRequest\(request\.headers\)\s+if \(limited\) return limited/,
      file
    )
    assert.match(route, /getShared(Screenshot|ReplaySession)\(token/, file)
    // No session, and no run ID taken from the address.
    assert.doesNotMatch(route, /@clerk|runId/, file)
  }

  const request = await read("features/share/request.ts")
  assert.match(request, /rateLimit\("share", clientIp\(headers\)\)/)
  assert.match(request, /status: 429/)
})

test("the recording is only offered when the org's plan includes replay", async () => {
  const data = await read("features/share/data.ts")

  assert.match(
    data,
    /export async function canReplay\([\s\S]*?browserProvider !== "browserbase"[\s\S]*?return \(await getOrgLimits\(share\.orgId\)\)\.replay/
  )
  assert.match(
    data,
    /export async function getSharedReplaySession\([\s\S]*?!\(await canReplay\(resolved\)\)\) return undefined/
  )
  // The public payload is built by the redaction helpers.
  assert.match(data, /graph: redactGraph\(graph, nodeRegistry\)/)
  assert.match(data, /redactRun\(/)
})
