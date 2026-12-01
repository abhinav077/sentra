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
}

export const nodeRegistry = {
  start: {
    type: "start",
    kind: "trigger",
    label: "Start",
    description: "Starts the workflow when Run is pressed.",
    icon: MousePointerClick,
    accent: "bg-blue-500 text-white",
    fields: [],
    outputs: [],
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
