# Sentra

A collaborative, visual builder for browser-automation workflows. Drag steps
onto a canvas, wire them together, and press **Run**: a cloud browser carries
out each step while the canvas and the logs panel update live.

## Features

- **Organizations and auth**: Clerk. Every workflow belongs to an organization.
- **Realtime canvas**: React Flow synced through Liveblocks, with live cursors
  and avatars. It autosaves to Postgres (Neon + Drizzle).
- **Nodes**
  | Node | What it does | Outputs |
  | --- | --- | --- |
  | Start | Trigger: the workflow begins here, with the inputs it asks for | its inputs, `startedAt` |
  | Open URL | Navigates the browser | `url`, `title` |
  | Log in | Signs in with a saved login (password encrypted, never sent to the AI) and stays signed in between runs | `url`, `loggedIn`, `sessionReused`, `message` |
  | Act | One natural-language action ("click Sign in") | `message`, `success`, `url` |
  | Extract | Pulls data from the page | `extraction`, `url` |
  | Observe | Lists matching elements and actions on the page | `actions`, `url` |
  | Agent | Multi-step autonomous task | `message`, `success`, `url` |
  | Send Email | Sends an email through Resend | `id` |
  | HTTP Request | Calls an API or a URL without the browser (public addresses only) | `status`, `body`, `ok` |
  | Condition | Continues on its True or its False output | `result` |
  | Loop | Repeats the steps on "For each" once per item, then continues from "Done" | `item`, `index` (inside); `count`, `results` (after) |
  | Wait | Pauses for up to 300 seconds | `seconds` |
  | Screenshot | Saves a picture of the current page (visible part or full page) | `url`, `title` |
  | Send to Slack / Discord | Posts a message to an incoming webhook | `ok` |
  | Google Sheets | Appends rows to a sheet shared with the service account | `rows`, `range`, `url` |
- **Connections**: any field can reference an upstream output as
  `{{Node Title.key}}`. The Editor tab lists the available ones as clickable chips.
- **Runs**: Trigger.dev runs the graph in dependency order using Stagehand on
  Browserbase. Node status (running, success, failed) streams back over
  Trigger.dev Realtime. Everyone in the room sees the run, and it can be
  stopped from the Run/Stop button.
- **Triggers**: besides the Run button, a workflow can run on a schedule
  (every hour, every day, chosen weekdays or a cron expression, in a timezone)
  and from a webhook (`POST /api/hooks/<token>`). The Start step defines named
  inputs; Run asks for them, a webhook call sends them as JSON, and a schedule
  uses their defaults. Steps use them as `{{Start.<name>}}`.
- **Notifications**: per workflow, an email (Resend) and/or a Slack message
  when a run fails or after every run. The Slack webhook URL is stored
  encrypted and never sent back to the browser.
- **Logs and output**: per-step timing in the Logs panel. Click a step to see
  its JSON output or its error.
- **Plans and limits**: Free and Pro per organization through Clerk Billing
  (`/billing`). The limits are set in `features/billing/plans.ts` and checked
  on the server whenever a run starts, whatever started it: runs per day,
  steps and minutes per run, and the Pro-only Agent step and session replay.
  Requests are rate-limited per caller in Postgres (`lib/rate-limit.ts`).

## Measured results

Measured with `scripts/benchmark.mjs` on one laptop: the Trigger.dev dev worker, a local headless Chrome, Gemini 3.1 Flash Lite on its free tier. Raw output is in `scripts/results/`. Times run from the moment the script asks for the run to the moment it finishes, so they include queueing and about 10 seconds of worker start-up in dev.

| Test | Result |
|---|---|
| Benchmark suite: 12 tasks (API calls, a loop, a condition, screenshots, typed extraction, act, observe, extract then summarise) | 12 of 12 succeeded; median 24.8s; about $0.001 per run |
| Cached replay: the same two-click workflow run 4 times | Run 1 asked the AI (12,400 tokens, 36.2s, $0.0032); runs 2 to 4 replayed saved actions: 0 tokens, 18.9s median. That is 48% faster and 100% fewer AI tokens |
| Load test: runs started at the same moment, no AI | 5, 10 and 20 at once: all succeeded (35 of 35); 20 at once finished in 27.5s |
| Rate limiter under concurrency: 40 requests at the same moment against a limit of 10 (real database) | Exactly 10 passed and 30 were refused; the counter reached 40 |

Limits of these numbers: one machine, one day, 12 tasks and 4 cached runs, so treat them as a snapshot. No run needed a retry, so the retry logic has no measured result. The load test uses steps without the AI because Gemini's free tier allows 15 requests a minute.

Reproduce: start `npm run trigger:dev` with `BROWSER_PROVIDER=local`, then run `node --env-file=.env.local scripts/benchmark.mjs bench`, `cache` or `load 5 10 20`. The rate-limiter check needs no worker: `npx tsx --env-file=.env.local scripts/rate-limit-check.ts`.

## Getting started

1. Install: `npm install`
2. Copy `.env.example` to `.env.local` and fill it in.
3. Create the database tables: `npm run db:migrate`
4. Start the app and the task worker, in two terminals:

   ```bash
   npm run dev
   ```

   ```bash
   npm run trigger:dev
   ```

5. Add the task variables (Browserbase, model key, Resend) to your Trigger.dev
   project's **Development** environment. Tasks read env vars from Trigger.dev,
   not from `.env.local`.
6. Plans (optional): in the Clerk dashboard, enable Billing for organizations
   and create an organization plan with the key `pro`. Until then every
   organization is on Free; set `DEV_PLAN=pro` in `.env.local` to use Pro
   features while developing.

## Scripts

| Script | |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js |
| `npm run trigger:dev` | Local Trigger.dev worker |
| `npm test` | Unit tests (`node --test`) |
| `npm run typecheck` / `lint` / `format` | Checks |
| `npm run db:generate` / `db:migrate` / `db:studio` | Drizzle |

## Deploying

- Web app: deploy to Vercel with the variables from `.env.example`.
- Tasks: `npx trigger.dev@4.5.9 deploy`, then set the task variables on the
  Production environment in the Trigger.dev dashboard.

## Adding a node type

1. Add an entry to `nodeRegistry` in
   `features/workflows/nodes/nodes-registery.ts` (fields, outputs, icon, color).
2. Add an executor with the same key in `src/trigger/executors.ts`.
