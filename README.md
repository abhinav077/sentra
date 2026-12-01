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
  | Start | Trigger: the workflow begins here | – |
  | Open URL | Navigates the browser | `url`, `title` |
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
- **Logs and output**: per-step timing in the Logs panel. Click a step to see
  its JSON output or its error.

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
