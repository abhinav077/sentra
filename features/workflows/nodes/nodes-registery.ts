import type { Node } from "@xyflow/react"

import type { Plan } from "@/features/billing/plans"
import {
  Bot,
  Eye,
  Globe,
  LogIn,
  Mail,
  MousePointerClick,
  Sparkles,
  Table,
  WandSparkles,
  type LucideIcon,
} from "lucide-react"
import {
  ArrowLeftRight,
  Camera,
  Hash,
  MessagesSquare,
  Repeat,
  Sheet,
  Split,
  Timer,
} from "lucide-react"

import { CONDITION_OPERATORS } from "@/features/workflows/lib/control-flow"

export type StepNodeKind = "trigger" | "action"

// One editable field on a node, rendered as an input in the Editor tab and as a
// summary row on the canvas node.
export type NodeField = {
  key: string
  label: string
  placeholder?: string
  required?: boolean
  multiline?: boolean
  // How the field is edited (see components/field-control.tsx). Without it,
  // a plain text input. Whatever the editor, the value is stored as a string.
  // - "fields": a list of named, typed columns (lib/extract-fields.ts), as JSON
  // - "inputs": the run inputs a Start step asks for, as JSON
  // - "select": one of `options`
  // - "login": a saved login, by ID
  input?: "fields" | "inputs" | "select" | "login"
  options?: { value: string; label: string }[]
  // The value is a credential (a webhook URL, an API key in a header). It is
  // left out of public share pages.
  secret?: boolean
  // A line under the input in the Editor.
  hint?: string
}

// One value a node produces when it runs. Downstream nodes reference it in
// their fields as {{<node title>.<key>}}.
export type NodeOutput = {
  key: string
  label: string
}

// A node type's manifest entry. Add a node by adding an entry to nodeRegistry
// and a matching executor in src/trigger/executors.ts.
export type NodeDefinition = {
  type: string
  kind: StepNodeKind
  label: string
  // What the step does, in one or two sentences. Shown as a tooltip in the
  // Toolbar and given to the AI workflow builder.
  description: string
  icon: LucideIcon
  accent: string // Tailwind classes for the icon chip color
  fields: NodeField[]
  outputs: NodeOutput[]
  // The plan an org needs to run this step. Without it, every plan can.
  plan?: Plan
  // A step that branches has one output handle per entry instead of a single
  // one. The IDs are the edges' sourceHandle; BRANCH_HANDLES in
  // lib/execution.ts decides what each one means in a run.
  branches?: { id: string; label: string }[]
}

export const nodeRegistry = {
  start: {
    type: "start",
    kind: "trigger",
    label: "Start",
    description:
      "Starts the workflow: from the Run button, on a schedule or from a webhook. Its inputs are values a run is started with.",
    icon: MousePointerClick,
    accent: "bg-blue-500 text-white",
    fields: [
      {
        key: "inputs",
        label: "Inputs",
        input: "inputs",
        required: false,
        hint: "Values this workflow asks for when it starts. Use one in a later step as {{Start.name}}.",
      },
    ],
    // Its inputs are outputs too (see nodes/node-outputs.ts).
    outputs: [{ key: "startedAt", label: "Started at" }],
  },
  "open-url": {
    type: "open-url",
    kind: "action",
    label: "Open URL",
    description:
      "Opens a web page in the browser. Every browser workflow begins with one.",
    icon: Globe,
    accent: "bg-emerald-500 text-white",
    fields: [
      {
        key: "url",
        label: "URL",
        placeholder: "https://youtube.com",
        required: true,
      },
    ],
    outputs: [
      { key: "url", label: "URL" },
      { key: "title", label: "Title" },
    ],
  },
  login: {
    type: "login",
    kind: "action",
    label: "Log in",
    description:
      "Signs in to a site with one of your saved logins, and stays signed in between runs. Put it before the steps that need the account.",
    icon: LogIn,
    accent: "bg-teal-600 text-white",
    fields: [
      {
        key: "login",
        label: "Saved login",
        required: true,
        input: "login",
        // An ID from this workspace: it means nothing on a public page.
        secret: true,
        hint: "Opens the login's sign-in page and signs in. If the browser is still signed in from an earlier run, it carries on. The password is never sent to the AI.",
      },
    ],
    outputs: [
      { key: "url", label: "URL" },
      { key: "loggedIn", label: "Logged in" },
      { key: "sessionReused", label: "Session reused" },
      { key: "message", label: "Message" },
    ],
  },
  act: {
    type: "act",
    kind: "action",
    label: "Act",
    description:
      "Does one thing on the current page, described in plain language: click, type, select, scroll or press a key.",
    icon: WandSparkles,
    accent: "bg-violet-500 text-white",
    fields: [
      {
        key: "instruction",
        label: "Instruction",
        placeholder: "Click the sign in button",
        required: true,
        multiline: true,
      },
    ],
    outputs: [
      { key: "message", label: "Message" },
      { key: "success", label: "Success" },
      { key: "url", label: "URL" },
    ],
  },
  extract: {
    type: "extract",
    kind: "action",
    label: "Extract",
    description:
      "Reads information from the current page. With fields it returns one row per item; without them, free text.",
    icon: Table,
    accent: "bg-amber-500 text-white",
    fields: [
      {
        key: "instruction",
        label: "Instruction",
        placeholder: "All product names and prices",
        required: true,
        multiline: true,
      },
      {
        key: "fields",
        label: "Fields",
        input: "fields",
        hint: "Name the values you want and get one clean row per item. Leave empty for free text.",
      },
    ],
    outputs: [
      { key: "extraction", label: "Extraction" },
      { key: "url", label: "URL" },
    ],
  },
  observe: {
    type: "observe",
    kind: "action",
    label: "Observe",
    description:
      "Lists the elements on the current page that match a description, without clicking anything.",
    icon: Eye,
    accent: "bg-sky-500 text-white",
    fields: [
      {
        key: "instruction",
        label: "Instruction",
        placeholder: "Find every link in the navigation menu",
        required: true,
        multiline: true,
      },
    ],
    outputs: [
      { key: "actions", label: "Actions" },
      { key: "url", label: "URL" },
    ],
  },
  agent: {
    type: "agent",
    kind: "action",
    label: "Agent",
    description:
      "Works towards a goal on its own across many pages and actions. Slow and costly; for tasks that can't be spelled out as steps.",
    icon: Bot,
    accent: "bg-rose-500 text-white",
    fields: [
      {
        key: "instruction",
        label: "Instruction",
        placeholder: "Find the cheapest flight from SFO to JFK next Friday",
        required: true,
        multiline: true,
      },
    ],
    outputs: [
      { key: "message", label: "Message" },
      { key: "success", label: "Success" },
      { key: "url", label: "URL" },
    ],
    plan: "pro",
  },
  transform: {
    type: "transform",
    kind: "action",
    label: "AI Transform",
    description:
      "Rewrites text with AI, without the browser: summarize, translate, classify or reformat an earlier step's output.",
    icon: Sparkles,
    accent: "bg-fuchsia-500 text-white",
    fields: [
      {
        key: "input",
        label: "Input",
        placeholder: "{{Extract 1.extraction}}",
        required: true,
        multiline: true,
      },
      {
        key: "instruction",
        label: "Instruction",
        placeholder: "Summarize this in three bullet points",
        required: true,
        multiline: true,
      },
    ],
    outputs: [{ key: "text", label: "Text" }],
  },
  "send-email": {
    type: "send-email",
    kind: "action",
    label: "Send Email",
    description: "Sends a plain-text email.",
    icon: Mail,
    accent: "bg-orange-500 text-white",
    fields: [
      {
        key: "to",
        label: "To",
        placeholder: "someone@example.com",
        required: true,
      },
      {
        key: "subject",
        label: "Subject",
        placeholder: "Your daily report",
        required: true,
      },
      {
        key: "body",
        label: "Body",
        placeholder: "Here is what I found: {{Extract 1.extraction}}",
        required: true,
        multiline: true,
      },
    ],
    outputs: [{ key: "id", label: "Email ID" }],
  },
  "http-request": {
    type: "http-request",
    kind: "action",
    label: "HTTP Request",
    description:
      "Calls a web address or an API without the browser and returns its answer.",
    icon: ArrowLeftRight,
    accent: "bg-teal-500 text-white",
    fields: [
      {
        key: "method",
        label: "Method",
        input: "select",
        options: ["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => ({
          value: method,
          label: method,
        })),
      },
      {
        key: "url",
        label: "URL",
        placeholder: "https://api.example.com/items",
        required: true,
      },
      {
        key: "headers",
        label: "Headers",
        placeholder: "Authorization: Bearer your-key",
        multiline: true,
        secret: true,
        hint: "One per line, as Name: value.",
      },
      {
        key: "body",
        label: "Body",
        placeholder: '{"name": "{{Extract 1.extraction}}"}',
        multiline: true,
        hint: "Sent with POST, PUT and PATCH.",
      },
    ],
    outputs: [
      { key: "status", label: "Status" },
      { key: "body", label: "Body" },
      { key: "ok", label: "OK" },
    ],
  },
  condition: {
    type: "condition",
    kind: "action",
    label: "Condition",
    description:
      "Checks a value and continues on one of two paths: True or False.",
    icon: Split,
    accent: "bg-indigo-500 text-white",
    fields: [
      {
        key: "left",
        label: "Value",
        placeholder: "{{Extract 1.extraction}}",
        required: true,
      },
      {
        key: "operator",
        label: "Check",
        input: "select",
        options: CONDITION_OPERATORS.map(({ value, label }) => ({
          value,
          label,
        })),
      },
      {
        key: "right",
        label: "Compare with",
        placeholder: "42",
        hint: "Not needed for “is empty” and “is not empty”.",
      },
    ],
    outputs: [{ key: "result", label: "Result" }],
    branches: [
      { id: "true", label: "True" },
      { id: "false", label: "False" },
    ],
  },
  loop: {
    type: "loop",
    kind: "action",
    label: "Loop",
    description:
      "Repeats the steps on its “For each” output once for every item of a list, then continues from “Done”.",
    icon: Repeat,
    accent: "bg-lime-600 text-white",
    fields: [
      {
        key: "items",
        label: "Items",
        placeholder: "{{Extract 1.extraction}}",
        required: true,
        multiline: true,
        hint: "A list from an earlier step, or one item per line. Steps inside the loop use this step’s Item output, or a row’s value by its name, such as {{Loop 1.title}}.",
      },
      {
        key: "limit",
        label: "Max items",
        placeholder: "10",
        hint: "Leave empty to go through the whole list (up to 100 items).",
      },
    ],
    outputs: [
      { key: "item", label: "Item" },
      { key: "index", label: "Item number" },
      { key: "count", label: "Count" },
      { key: "results", label: "Results" },
    ],
    branches: [
      { id: "each", label: "For each" },
      { id: "done", label: "Done" },
    ],
  },
  wait: {
    type: "wait",
    kind: "action",
    label: "Wait",
    description: "Pauses the workflow for a number of seconds.",
    icon: Timer,
    accent: "bg-slate-500 text-white",
    fields: [
      {
        key: "seconds",
        label: "Seconds",
        placeholder: "5",
        required: true,
        hint: "Up to 300 seconds.",
      },
    ],
    outputs: [{ key: "seconds", label: "Seconds" }],
  },
  screenshot: {
    type: "screenshot",
    kind: "action",
    label: "Screenshot",
    description:
      "Takes a picture of the page the browser is on. It appears in the run's output.",
    icon: Camera,
    accent: "bg-pink-500 text-white",
    fields: [
      {
        key: "area",
        label: "Area",
        input: "select",
        options: [
          { value: "viewport", label: "Visible part" },
          { value: "full", label: "Full page" },
        ],
      },
    ],
    outputs: [
      { key: "url", label: "URL" },
      { key: "title", label: "Title" },
    ],
  },
  slack: {
    type: "slack",
    kind: "action",
    label: "Send to Slack",
    description: "Posts a message to a Slack channel through a webhook.",
    icon: Hash,
    accent: "bg-[#4A154B] text-white",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        placeholder: "https://hooks.slack.com/services/…",
        required: true,
        secret: true,
        hint: "Create one in Slack under Apps → Incoming Webhooks.",
      },
      {
        key: "message",
        label: "Message",
        placeholder: "New prices: {{Extract 1.extraction}}",
        required: true,
        multiline: true,
      },
    ],
    outputs: [{ key: "ok", label: "Sent" }],
  },
  discord: {
    type: "discord",
    kind: "action",
    label: "Send to Discord",
    description: "Posts a message to a Discord channel through a webhook.",
    icon: MessagesSquare,
    accent: "bg-[#5865F2] text-white",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        placeholder: "https://discord.com/api/webhooks/…",
        required: true,
        secret: true,
        hint: "Create one in Discord under Channel settings → Integrations → Webhooks.",
      },
      {
        key: "message",
        label: "Message",
        placeholder: "New prices: {{Extract 1.extraction}}",
        required: true,
        multiline: true,
      },
    ],
    outputs: [{ key: "ok", label: "Sent" }],
  },
  "google-sheets": {
    type: "google-sheets",
    kind: "action",
    label: "Google Sheets",
    description: "Adds rows to the end of a Google Sheet.",
    icon: Sheet,
    accent: "bg-green-600 text-white",
    fields: [
      {
        key: "spreadsheet",
        label: "Spreadsheet",
        placeholder: "https://docs.google.com/spreadsheets/d/…",
        required: true,
        hint: "The sheet's link or ID. Share the sheet with the service account's email as an Editor first.",
      },
      {
        key: "sheet",
        label: "Tab",
        placeholder: "Sheet1",
        hint: "Leave empty for the first tab.",
      },
      {
        key: "rows",
        label: "Rows",
        placeholder: "{{Extract 1.extraction}}",
        required: true,
        multiline: true,
        hint: "A list of rows, usually a typed Extract's output. Named values become columns, with a header row when the tab is empty.",
      },
    ],
    outputs: [
      { key: "rows", label: "Rows added" },
      { key: "range", label: "Range" },
      { key: "url", label: "Spreadsheet URL" },
    ],
  },
} satisfies Record<string, NodeDefinition>

export type NodeType = keyof typeof nodeRegistry

export function getNodeDefinition(type: NodeType): NodeDefinition {
  return nodeRegistry[type]
}

// Plain JSON only (synced through Liveblocks). type keys into the registry;
// kind and title are denormalized so the server can read them without the registry.
export type StepNodeData = {
  type: NodeType
  kind: StepNodeKind
  title: string
  values: Record<string, string>
}

export type StepNodeType = Node<StepNodeData, "step">
