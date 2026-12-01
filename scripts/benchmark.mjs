// Benchmark and load test for the run engine. Needs the Trigger.dev worker
// running (npm run trigger:dev) with BROWSER_PROVIDER=local, so it costs no
// Browserbase minutes.
//
//   node --env-file=.env.local scripts/benchmark.mjs bench      # task suite
//   node --env-file=.env.local scripts/benchmark.mjs cache      # first vs cached run
//   node --env-file=.env.local scripts/benchmark.mjs load 5 10  # N runs at once, no AI
//
// It inserts a scratch workflow (needed for the run history and step cache)
// and deletes it at the end. Results are printed and saved to
// scripts/results/<mode>-<time>.json.
import { mkdirSync, writeFileSync } from "node:fs"

import { neon } from "@neondatabase/serverless"
import { runs, tasks } from "@trigger.dev/sdk"

const sql = neon(process.env.DATABASE_URL)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const node = (id, type, title, values = {}) => ({
  id,
  type: "step",
  position: { x: 0, y: 0 },
  data: { type, kind: type === "start" ? "trigger" : "action", title, values },
})
const chain = (...nodes) => ({
  nodes,
  edges: nodes.slice(1).map((n, i) => ({
    id: `e${i}`,
    source: nodes[i].id,
    target: n.id,
  })),
})
const start = () => node("s", "start", "Start")

const BOOKS = "https://books.toscrape.com"
const fields = (...names) =>
  JSON.stringify(names.map((name) => ({ name, type: "text" })))

// ai = the task asks the model for something (Gemini's free tier is 15
// requests a minute, so these are paced).
const TASKS = [
  {
    name: "HTTP GET and a 4-item loop",
    graph: {
      nodes: [
        start(),
        node("h", "http-request", "Todos", {
          method: "GET",
          url: "https://jsonplaceholder.typicode.com/todos?_limit=4",
        }),
        node("l", "loop", "Each todo", { items: "{{Todos.body}}" }),
        node("w", "wait", "Pause", { seconds: "1" }),
      ],
      edges: [
        { id: "1", source: "s", target: "h" },
        { id: "2", source: "h", target: "l" },
        { id: "3", source: "l", target: "w", sourceHandle: "each" },
      ],
    },
  },
  {
    name: "HTTP POST",
    graph: chain(
      start(),
      node("h", "http-request", "Create", {
        method: "POST",
        url: "https://jsonplaceholder.typicode.com/posts",
        headers: "Content-Type: application/json",
        body: '{"title":"sentra"}',
      })
    ),
  },
  {
    name: "Condition on an API answer",
    graph: {
      nodes: [
        start(),
        node("h", "http-request", "Todo", {
          method: "GET",
          url: "https://jsonplaceholder.typicode.com/todos/1",
        }),
        node("c", "condition", "Done?", {
          left: "{{Todo.status}}",
          operator: "equals",
          right: "200",
        }),
        node("w", "wait", "Yes branch", { seconds: "1" }),
      ],
      edges: [
        { id: "1", source: "s", target: "h" },
        { id: "2", source: "h", target: "c" },
        { id: "3", source: "c", target: "w", sourceHandle: "true" },
      ],
    },
  },
  {
    name: "Open a page and take a full-page screenshot",
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: BOOKS }),
      node("p", "screenshot", "Shot", { area: "full" })
    ),
  },
  {
    name: "Open three pages in a row",
    graph: chain(
      start(),
      node("a", "open-url", "A", { url: "https://example.com" }),
      node("b", "open-url", "B", { url: "https://quotes.toscrape.com" }),
      node("c", "open-url", "C", { url: BOOKS })
    ),
  },
  {
    name: "Typed Extract: book titles and prices",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: BOOKS }),
      node("e", "extract", "Books", {
        instruction: "Every book shown on the page",
        fields: fields("Title", "Price"),
      })
    ),
  },
  {
    name: "Typed Extract: quotes and authors",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: "https://quotes.toscrape.com" }),
      node("e", "extract", "Quotes", {
        instruction: "Every quote on the page",
        fields: fields("Quote", "Author"),
      })
    ),
  },
  {
    name: "Extract the heading of a page (free text)",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: "https://example.com" }),
      node("e", "extract", "Heading", {
        instruction: "The main heading of the page",
      })
    ),
  },
  {
    name: "Act: open a category",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: BOOKS }),
      node("a", "act", "Click", {
        instruction: "Click the Travel category in the sidebar",
      })
    ),
  },
  {
    name: "Observe the navigation links",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: "https://quotes.toscrape.com" }),
      node("b", "observe", "Links", {
        instruction: "Find the Login link in the page header",
      })
    ),
  },
  {
    name: "Browse, extract, then summarise with the AI",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: "https://news.ycombinator.com" }),
      node("e", "extract", "Posts", {
        instruction: "The titles of the first 5 posts",
      }),
      node("t", "transform", "Summary", {
        input: "{{Posts.extraction}}",
        instruction: "Write one sentence about what these posts cover",
      })
    ),
  },
  {
    name: "Act then Extract on a second page",
    ai: true,
    graph: chain(
      start(),
      node("o", "open-url", "Open", { url: "https://quotes.toscrape.com" }),
      node("a", "act", "Next", { instruction: "Click the Next button" }),
      node("e", "extract", "Authors", {
        instruction: "The author of every quote on the page",
      })
    ),
  },
]

async function scratchWorkflow() {
  const [org] = await sql`select org_id from workflows limit 1`
  const [row] = await sql`
    insert into workflows (org_id, name) values (${org.org_id}, 'zz benchmark scratch')
    returning id, org_id`
  return { id: row.id, orgId: row.org_id }
}

async function cleanup(workflow) {
  await sql`delete from workflows where id = ${workflow.id}`
}

// Runs one graph and waits for it. The task saves its own result row.
async function runOnce(workflow, graph, tags = []) {
  const began = Date.now()
  const handle = await tasks.trigger(
    "run-workflow",
    {
      workflowId: workflow.id,
      orgId: workflow.orgId,
      trigger: "manual",
      graph,
    },
    { tags: ["benchmark", ...tags] }
  )
  const finished = await runs.poll(handle.id, { pollIntervalMs: 1000 })
  const wallMs = Date.now() - began
  await sleep(1500) // the task writes its row just before it ends
  const [row] = await sql`
    select status, state, error, input_tokens, output_tokens, browser_seconds, cost_usd
    from workflow_runs where id = ${handle.id}`
  const steps = Object.values(row?.state?.steps ?? {})
  return {
    runId: handle.id,
    ok: finished.status === "COMPLETED",
    wallMs,
    runMs: finished.durationMs ?? null,
    error: row?.error ?? finished.error?.message ?? null,
    tokens: (row?.input_tokens ?? 0) + (row?.output_tokens ?? 0),
    costUsd: row?.cost_usd ?? 0,
    retriedSteps: steps.filter((s) => s.retries?.length).length,
    recoveredSteps: steps.filter(
      (s) => s.retries?.length && s.status === "success"
    ).length,
    cache: steps.map((s) => s.cache).filter(Boolean),
  }
}

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0)

function save(mode, data) {
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true })
  const file = new URL(`./results/${mode}-${Date.now()}.json`, import.meta.url)
  writeFileSync(file, JSON.stringify(data, null, 2))
  console.log(`\nSaved ${file.pathname}`)
}

async function bench() {
  const workflow = await scratchWorkflow()
  const results = []
  try {
    for (const task of TASKS) {
      process.stdout.write(`${task.name} ... `)
      const result = await runOnce(workflow, task.graph)
      results.push({ name: task.name, ai: !!task.ai, ...result })
      console.log(
        `${result.ok ? "ok" : "FAILED"} ${(result.wallMs / 1000).toFixed(1)}s $${result.costUsd.toFixed(4)}` +
          (result.retriedSteps ? ` (retried ${result.retriedSteps})` : "") +
          (result.ok ? "" : `  ${result.error}`)
      )
      if (task.ai) await sleep(8000) // stay under Gemini's 15 requests a minute
    }
  } finally {
    await cleanup(workflow)
  }
  const ok = results.filter((r) => r.ok)
  const summary = {
    tasks: results.length,
    succeeded: ok.length,
    successRate: pct(ok.length, results.length),
    medianSeconds: +(median(ok.map((r) => r.wallMs)) / 1000).toFixed(1),
    avgCostUsd: +avg(results.map((r) => r.costUsd)).toFixed(5),
    totalCostUsd: +results.reduce((a, r) => a + r.costUsd, 0).toFixed(4),
    tasksWithARetry: results.filter((r) => r.retriedSteps).length,
    retriedStepsRecovered: results.reduce((a, r) => a + r.recoveredSteps, 0),
    retriedSteps: results.reduce((a, r) => a + r.retriedSteps, 0),
    aiTasks: results.filter((r) => r.ai).length,
    aiTasksSucceeded: results.filter((r) => r.ai && r.ok).length,
  }
  console.log("\n", summary)
  save("bench", { summary, results })
}

// The same Act + Extract flow three times: the first run asks the AI, the
// next ones replay the saved action.
async function cache() {
  const workflow = await scratchWorkflow()
  const graph = chain(
    start(),
    node("o", "open-url", "Open", { url: BOOKS }),
    node("a", "act", "Travel", {
      instruction: "Click the Travel category in the sidebar",
    }),
    node("b", "act", "Back", {
      instruction: "Click the Books link in the breadcrumb",
    })
  )
  const results = []
  try {
    for (let i = 1; i <= 4; i++) {
      const result = await runOnce(workflow, graph)
      results.push({ run: i, ...result })
      console.log(
        `run ${i}: ${result.ok ? "ok" : "FAILED " + result.error} ${(result.wallMs / 1000).toFixed(1)}s tokens ${result.tokens} $${result.costUsd.toFixed(4)} cache [${result.cache}]`
      )
      await sleep(8000)
    }
  } finally {
    await cleanup(workflow)
  }
  const [first, ...cached] = results
  const good = cached.filter((r) => r.ok)
  if (first.ok && good.length) {
    console.log("\n", {
      firstRunSeconds: +(first.wallMs / 1000).toFixed(1),
      cachedMedianSeconds: +(median(good.map((r) => r.wallMs)) / 1000).toFixed(
        1
      ),
      fasterPercent: 100 - pct(median(good.map((r) => r.wallMs)), first.wallMs),
      firstRunTokens: first.tokens,
      cachedAvgTokens: Math.round(avg(good.map((r) => r.tokens))),
      cheaperPercent: 100 - pct(avg(good.map((r) => r.costUsd)), first.costUsd),
    })
  }
  save("cache", { results })
}

// N runs started at the same moment, none of them using the AI or a browser.
async function load(sizes) {
  const workflow = await scratchWorkflow()
  const graph = {
    nodes: [
      start(),
      node("h", "http-request", "Todos", {
        method: "GET",
        url: "https://jsonplaceholder.typicode.com/todos?_limit=3",
      }),
      node("l", "loop", "Each", { items: "{{Todos.body}}" }),
      node("w", "wait", "Pause", { seconds: "1" }),
    ],
    edges: [
      { id: "1", source: "s", target: "h" },
      { id: "2", source: "h", target: "l" },
      { id: "3", source: "l", target: "w", sourceHandle: "each" },
    ],
  }
  const all = []
  try {
    for (const n of sizes) {
      const began = Date.now()
      const results = await Promise.all(
        Array.from({ length: n }, () => runOnce(workflow, graph, ["load"]))
      )
      const ok = results.filter((r) => r.ok)
      const row = {
        concurrent: n,
        succeeded: ok.length,
        totalSeconds: +((Date.now() - began) / 1000).toFixed(1),
        medianSeconds: +(median(results.map((r) => r.wallMs)) / 1000).toFixed(
          1
        ),
        slowestSeconds: +(
          Math.max(...results.map((r) => r.wallMs)) / 1000
        ).toFixed(1),
      }
      all.push(row)
      console.log(row)
      await sleep(3000)
    }
  } finally {
    await cleanup(workflow)
  }
  save("load", { all })
}

const [mode, ...rest] = process.argv.slice(2)
if (mode === "bench") await bench()
else if (mode === "cache") await cache()
else if (mode === "load") await load(rest.length ? rest.map(Number) : [5, 10])
else console.log("Usage: bench | cache | load <sizes…>")
