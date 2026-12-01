import type { Node } from "@xyflow/react"
import {
  Bot,
  Eye,
  Globe,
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
  // "fields" is a list of named, typed columns (see lib/extract-fields.ts),
  // stored as JSON. Everything else is plain text.
  input?: "fields"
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
  icon: LucideIcon
  accent: string // Tailwind classes for the icon chip color
  fields: NodeField[]
  outputs: NodeOutput[]
}

export const nodeRegistry = {
  start: {
    type: "start",
    kind: "trigger",
    label: "Start",
    icon: MousePointerClick,
    accent: "bg-blue-500 text-white",
    fields: [],
    outputs: [],
  },
  "open-url": {
    type: "open-url",
    kind: "action",
    label: "Open URL",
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
  act: {
    type: "act",
    kind: "action",
    label: "Act",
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
