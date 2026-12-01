import assert from "node:assert/strict"
import test from "node:test"

import {
  buildGraph,
  describeChange,
  describeGraph,
  sameStructure,
} from "../features/workflows/lib/ai-workflow.ts"
import {
  estimateNodeHeight,
  layoutColumns,
} from "../features/workflows/lib/layout.ts"

const catalog = {
  start: {
    kind: "trigger",
    label: "Start",
    description: "",
    fields: [],
    outputs: [],
  },
  "open-url": {
    kind: "action",
    label: "Open URL",
    description: "",
    fields: [{ key: "url", label: "URL", required: true }],
    outputs: [
      { key: "url", label: "URL" },
      { key: "title", label: "Title" },
    ],
  },
  extract: {
    kind: "action",
    label: "Extract",
    description: "",
    fields: [
      { key: "instruction", label: "Instruction", required: true },
      { key: "fields", label: "Fields", input: "fields" },
    ],
    outputs: [
      { key: "extraction", label: "Extraction" },
      { key: "url", label: "URL" },
    ],
  },
  "send-email": {
    kind: "action",
    label: "Send Email",
    description: "",
    fields: [
      { key: "to", label: "To", required: true },
      { key: "subject", label: "Subject", required: true },
      { key: "body", label: "Body", required: true },
    ],
    outputs: [{ key: "id", label: "Email ID" }],
  },
}

const node = (id, type, title, values = {}, position = { x: 0, y: 0 }) => ({
  id,
  type: "step",
  position,
  data: { type, kind: type === "start" ? "trigger" : "action", title, values },
})
const starter = { nodes: [node("trigger-1", "start", "Start")], edges: [] }

let counter = 0
const build = (steps, current = starter) => {
  counter = 0
  return buildGraph({
    steps,
    catalog,
    current,
    newId: () => `new-${++counter}`,
  })
}

const hn = [
  {
    id: "n1",
    type: "open-url",
    title: "Open HN",
    after: ["start"],
    values: { url: "https://news.ycombinator.com" },
  },
  {
    id: "n2",
    type: "extract",
    title: "Top posts",
    after: ["n1"],
    values: { instruction: "The top 5 posts" },
    fields: [
      { name: "title", type: "text" },
      { name: "link", type: "url" },
    ],
  },
  {
    id: "n3",
    type: "send-email",
    title: "Email me",
    after: ["n2"],
    values: {
      to: "me@example.com",
      subject: "HN",
      body: "{{Top posts.extraction}}",
    },
  },
]

test("a valid proposal becomes a wired graph on top of the trigger", () => {
  const { graph, issues, change } = build(hn)
  assert.deepEqual(issues, [])
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    ["trigger-1", "new-1", "new-2", "new-3"]
  )
  assert.deepEqual(
    graph.edges.map((e) => [e.source, e.target]),
    [
      ["trigger-1", "new-1"],
      ["new-1", "new-2"],
      ["new-2", "new-3"],
    ]
  )
  assert.equal(
    graph.nodes[2].data.values.fields,
    '[{"name":"title","type":"text"},{"name":"link","type":"url"}]'
  )
  assert.deepEqual(change, { added: 3, changed: 0, removed: 0 })
})

test("unknown types, missing fields and bad references are reported", () => {
  const { issues } = build([
    { id: "a", type: "open-url", title: "Open", after: ["start"], values: {} },
    { id: "b", type: "teleport", title: "Jump", after: ["a"], values: {} },
    {
      id: "c",
      type: "send-email",
      title: "Mail",
      after: ["a"],
      values: {
        to: "x@example.com",
        subject: "s",
        body: "{{Open.html}} {{Later.id}} {{Open.title}}",
      },
    },
    {
      id: "d",
      type: "extract",
      title: "Later",
      after: ["c", "nope"],
      values: { instruction: "x", bogus: "y" },
    },
  ])
  assert.equal(issues.length, 5)
  const all = issues.join("\n")
  assert.match(all, /"teleport" is not a step type/)
  assert.match(all, /"Open": URL \(url\) is required/)
  assert.match(all, /"Later" runs after "nope"/)
  assert.match(all, /"Open" has no output "html"\. Its outputs are: url, title/)
  assert.match(all, /no step called "Later" runs before it/)
})

test("fields a step type doesn't have are dropped, and titles are cleaned", () => {
  const { graph, issues } = build([
    {
      id: "a",
      type: "open-url",
      title: " Open {the}. site ",
      after: [],
      values: { url: "https://example.com", instruction: "x" },
    },
    {
      id: "b",
      type: "extract",
      title: "",
      after: [],
      values: { instruction: "Heading" },
    },
  ])
  assert.deepEqual(issues, [])
  assert.equal(graph.nodes[1].data.title, "Open the site")
  assert.deepEqual(graph.nodes[1].data.values, { url: "https://example.com" })
  assert.equal(graph.nodes[2].data.title, "Extract 2")
  // No "after": the first step follows the trigger, the next follows it.
  assert.deepEqual(
    graph.edges.map((e) => [e.source, e.target]),
    [
      ["trigger-1", "new-1"],
      ["new-1", "new-2"],
    ]
  )
})

test("duplicate titles, duplicate ids and loops are rejected", () => {
  const twins = build([
    {
      id: "a",
      type: "open-url",
      title: "Open",
      after: ["start"],
      values: { url: "a.com" },
    },
    {
      id: "a",
      type: "open-url",
      title: "Open 2",
      after: ["start"],
      values: { url: "b.com" },
    },
    {
      id: "b",
      type: "open-url",
      title: "Open",
      after: ["start"],
      values: { url: "c.com" },
    },
  ])
  assert.match(twins.issues.join("\n"), /share the id "a"/)
  assert.match(twins.issues.join("\n"), /Two steps are called "Open"/)

  const loop = build([
    {
      id: "a",
      type: "open-url",
      title: "A",
      after: ["b"],
      values: { url: "a.com" },
    },
    {
      id: "b",
      type: "open-url",
      title: "B",
      after: ["a"],
      values: { url: "b.com" },
    },
  ])
  assert.match(loop.issues.join("\n"), /"A" never runs/)

  const reachableLoop = build([
    {
      id: "a",
      type: "open-url",
      title: "A",
      after: ["start", "b"],
      values: { url: "a.com" },
    },
    {
      id: "b",
      type: "open-url",
      title: "B",
      after: ["a"],
      values: { url: "b.com" },
    },
  ])
  assert.match(reachableLoop.issues.join("\n"), /form a loop/)
  assert.match(build([]).issues[0], /at least one step/)
})

test("editing keeps the nodes, positions and edges of steps that stay", () => {
  const current = {
    nodes: [
      node("trigger-1", "start", "Start"),
      node(
        "uuid-open",
        "open-url",
        "Open HN",
        { url: "https://news.ycombinator.com" },
        { x: 360, y: 0 }
      ),
      node(
        "uuid-extract",
        "extract",
        "Top posts",
        { instruction: "The top 5 posts" },
        { x: 720, y: 0 }
      ),
      node(
        "uuid-orphan",
        "extract",
        "Unused",
        { instruction: "x" },
        { x: 0, y: 300 }
      ),
    ],
    edges: [
      { id: "e1", source: "trigger-1", target: "uuid-open", type: "workflow" },
      {
        id: "e2",
        source: "uuid-open",
        target: "uuid-extract",
        type: "workflow",
      },
    ],
  }
  const described = describeGraph(current, catalog)
  assert.deepEqual(
    described.steps.map((s) => [s.id, s.title, s.after]),
    [
      ["s1", "Open HN", ["start"]],
      ["s2", "Top posts", ["s1"]],
      ["s3", "Unused", []],
    ]
  )
  assert.equal(described.ids.get("s2"), "uuid-extract")

  const { graph, issues, change } = build(
    [
      described.steps[0],
      { ...described.steps[1], values: { instruction: "The top 10 posts" } },
      {
        id: "n1",
        type: "send-email",
        title: "Email me",
        after: ["s2"],
        values: {
          to: "me@example.com",
          subject: "HN",
          body: "{{Top posts.extraction}}",
        },
      },
    ],
    current
  )
  assert.deepEqual(issues, [])
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    ["trigger-1", "uuid-open", "uuid-extract", "new-1"]
  )
  assert.deepEqual(graph.nodes[1].position, { x: 360, y: 0 })
  assert.deepEqual(
    graph.edges.map((e) => e.id),
    ["e1", "e2", "uuid-extract->new-1"]
  )
  assert.deepEqual(change, { added: 1, changed: 1, removed: 1 })
  assert.equal(sameStructure(current, graph), false)
  assert.equal(
    sameStructure(current, {
      nodes: [...current.nodes].reverse(),
      edges: current.edges,
    }),
    true
  )
})

test("changes are described in a sentence", () => {
  assert.equal(
    describeChange({ added: 3, changed: 0, removed: 0 }),
    "Added 3 steps."
  )
  assert.equal(
    describeChange({ added: 1, changed: 2, removed: 1 }),
    "Added 1 step, changed 2 and removed 1."
  )
  assert.equal(
    describeChange({ added: 0, changed: 1, removed: 0 }),
    "Changed 1 step."
  )
  assert.equal(
    describeChange({ added: 0, changed: 0, removed: 0 }),
    "Nothing changed."
  )
})

test("layout puts steps in columns by depth and stacks siblings", () => {
  const box = (id, y = 0) => ({ id, y, width: 260, height: 90 })
  const positions = layoutColumns(
    [box("start"), box("a", 50), box("b", 10), box("c")],
    [
      { source: "start", target: "a" },
      { source: "start", target: "b" },
      { source: "a", target: "c" },
      { source: "b", target: "c" },
    ]
  )
  assert.deepEqual(Object.fromEntries(positions), {
    start: { x: 0, y: 0 },
    b: { x: 360, y: 0 },
    a: { x: 360, y: 138 },
    c: { x: 720, y: 0 },
  })
  assert.equal(estimateNodeHeight(0), 50)
  assert.equal(estimateNodeHeight(2), 106)
})

// The steps added after the first eight: a select, a secret, and the two
// that branch.
const moreCatalog = {
  ...catalog,
  "http-request": {
    kind: "action",
    label: "HTTP Request",
    description: "",
    fields: [
      {
        key: "method",
        label: "Method",
        input: "select",
        options: ["GET", "POST"],
      },
      { key: "url", label: "URL", required: true },
      { key: "headers", label: "Headers", secret: true },
    ],
    outputs: [
      { key: "status", label: "Status" },
      { key: "body", label: "Body" },
    ],
  },
  slack: {
    kind: "action",
    label: "Send to Slack",
    description: "",
    fields: [
      { key: "webhookUrl", label: "Webhook URL", required: true, secret: true },
      { key: "message", label: "Message", required: true },
    ],
    outputs: [{ key: "ok", label: "Sent" }],
  },
  condition: {
    kind: "action",
    label: "Condition",
    description: "",
    fields: [{ key: "left", label: "Value", required: true }],
    outputs: [{ key: "result", label: "Result" }],
    branches: true,
  },
}
const buildMore = (steps, current = starter) => {
  counter = 0
  return buildGraph({
    steps,
    catalog: moreCatalog,
    current,
    newId: () => `new-${++counter}`,
  })
}

test("the new steps are built, with a select held to its options", () => {
  const steps = [
    {
      id: "n1",
      type: "http-request",
      title: "Get rates",
      after: ["start"],
      values: { method: "POST", url: "https://api.test/rates" },
    },
    {
      id: "n2",
      type: "slack",
      title: "Tell the team",
      after: ["n1"],
      values: {
        webhookUrl: "https://hooks.slack.com/services/YOUR/WEBHOOK/URL",
        message: "Rates: {{Get rates.body}}",
      },
    },
  ]
  const { graph, issues } = buildMore(steps)
  assert.deepEqual(issues, [])
  assert.deepEqual(graph.nodes[1].data.values, {
    method: "POST",
    url: "https://api.test/rates",
  })
  assert.equal(graph.nodes[2].data.type, "slack")

  const wrong = buildMore([
    { ...steps[0], values: { ...steps[0].values, method: "FETCH" } },
  ])
  assert.match(
    wrong.issues.join("\n"),
    /"Get rates": method must be one of GET, POST, not "FETCH"/
  )
})

test("the AI is shown a mask instead of a secret, and the step keeps its value", async () => {
  const { SECRET_MASK } =
    await import("../features/workflows/lib/ai-workflow.ts")
  const secretUrl = "https://hooks.slack.com/services/T1/B1/real-secret"
  const current = {
    nodes: [
      node("trigger-1", "start", "Start"),
      node("uuid-http", "http-request", "Get rates", {
        url: "https://api.test/rates",
        headers: "Authorization: Bearer real-key",
      }),
      node("uuid-slack", "slack", "Tell the team", {
        webhookUrl: secretUrl,
        message: "old",
      }),
    ],
    edges: [
      { id: "e1", source: "trigger-1", target: "uuid-http", type: "workflow" },
      { id: "e2", source: "uuid-http", target: "uuid-slack", type: "workflow" },
    ],
  }
  const { steps } = describeGraph(current, moreCatalog)
  assert.doesNotMatch(JSON.stringify(steps), /real-secret|real-key/)
  assert.equal(steps[0].values.headers, SECRET_MASK)
  assert.equal(steps[1].values.webhookUrl, SECRET_MASK)

  // The AI copies the masks back and changes the message.
  const edited = buildMore(
    [steps[0], { ...steps[1], values: { ...steps[1].values, message: "new" } }],
    current
  )
  assert.deepEqual(edited.issues, [])
  assert.deepEqual(edited.graph.nodes[1].data.values, {
    url: "https://api.test/rates",
    headers: "Authorization: Bearer real-key",
  })
  assert.deepEqual(edited.graph.nodes[2].data.values, {
    webhookUrl: secretUrl,
    message: "new",
  })
  assert.deepEqual(edited.change, { added: 0, changed: 1, removed: 0 })

  // A mask on a new step stands for nothing.
  const invented = buildMore([
    {
      id: "n1",
      type: "slack",
      title: "Post",
      after: ["start"],
      values: { webhookUrl: SECRET_MASK, message: "hi" },
    },
  ])
  assert.match(
    invented.issues.join("\n"),
    /Webhook URL \(webhookUrl\) is required/
  )
})

test("the AI can't add a Condition or a Loop, or edit a workflow that has one", async () => {
  const { hasBranches } =
    await import("../features/workflows/lib/ai-workflow.ts")
  const { issues } = buildMore([
    {
      id: "n1",
      type: "condition",
      title: "Check",
      after: ["start"],
      values: { left: "1" },
    },
  ])
  assert.match(issues.join("\n"), /"condition" is not a step type/)
  assert.doesNotMatch(issues.join("\n"), /Use one of:.*condition/)

  assert.equal(hasBranches(starter, moreCatalog), false)
  assert.equal(
    hasBranches(
      { nodes: [...starter.nodes, node("c", "condition", "Check")], edges: [] },
      moreCatalog
    ),
    true
  )
})

test("the builder offers the new steps to the AI but not the ones that branch", async () => {
  const { readFile } = await import("node:fs/promises")
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8")
  const ai = await read("../features/workflows/ai.ts")
  const registry = await read("../features/workflows/nodes/nodes-registery.ts")

  assert.match(ai, /kind === "action" && !nodeCatalog\[type\]\.branches/)
  assert.match(ai, /if \(hasBranches\(current, nodeCatalog\)\)/)
  assert.match(ai, /z\.union\(stepSchemas\)/)
  assert.match(ai, /maxOutputTokens: 4000/)
  // Only the Condition and the Loop have more than one output.
  const branching = [
    ...registry.matchAll(/^ {4}type: "([a-z-]+)",[\s\S]*?^ {2}\},$/gm),
  ]
    .filter((match) => /^ {4}branches: \[/m.test(match[0]))
    .map((match) => match[1])
  assert.deepEqual(branching, ["condition", "loop"])
})
