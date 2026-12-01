// The AI calls behind the workflow builder and Fix with AI. Server only.

import { generateObject, NoObjectGeneratedError } from "ai"
import { z } from "zod"

import { getAiModel } from "@/lib/ai"
import {
  buildGraph,
  describeGraph,
  hasBranches,
  MAX_AI_STEPS,
  SECRET_MASK,
  TRIGGER_ID,
  type GraphChange,
  type NodeCatalog,
  type ProposedStep,
} from "./lib/ai-workflow"
import {
  EXTRACT_FIELD_TYPES,
  parseExtractFields,
  serializeExtractFields,
} from "./lib/extract-fields"
import { nodeRegistry, type NodeDefinition } from "./nodes/nodes-registery"
import type { WorkflowGraph } from "./nodes/workflow-graph"

// The registry without its icons and colors.
export const nodeCatalog: NodeCatalog = Object.fromEntries(
  (Object.values(nodeRegistry) as NodeDefinition[]).map((def) => [
    def.type,
    {
      kind: def.kind,
      label: def.label,
      description: def.description,
      fields: def.fields.map(
        ({ key, label, required, input, options, secret }) => ({
          key,
          label,
          required,
          input,
          options: options?.map((option) => option.value),
          secret,
        })
      ),
      outputs: def.outputs,
      branches: !!def.branches,
    },
  ])
)

// The steps the AI can build: every action but Condition and Loop (the short
// form it writes can't say which output a step hangs off).
const actionTypes = Object.keys(nodeCatalog).filter(
  (type) => nodeCatalog[type].kind === "action" && !nodeCatalog[type].branches
)

const fieldsSchema = z
  .array(
    z.object({
      name: z.string().describe('A short name, e.g. "title" or "price".'),
      type: z.enum(EXTRACT_FIELD_TYPES),
    })
  )
  .optional()
  .describe(
    "The values to read for each item. The step then returns one row per item."
  )

// One shape per step type, holding only that type's fields. (A single shape
// with every field optional led the model to fill in fields a step doesn't
// have, and once to never stop writing one.)
const stepSchemas = actionTypes.map((type) =>
  z.object({
    id: z
      .string()
      .describe(
        'An existing step keeps its id. A new step gets a new short id such as "n1".'
      ),
    type: z.literal(type),
    title: z.string().describe("A short, unique name without braces or dots."),
    after: z
      .array(z.string())
      .describe(
        `The ids of the steps that must finish before this one. The first step runs after "${TRIGGER_ID}".`
      ),
    ...Object.fromEntries(
      nodeCatalog[type].fields.map((field) => [
        field.key,
        field.input === "fields"
          ? fieldsSchema
          : field.options?.length
            ? z.enum(field.options as [string, ...string[]]).optional()
            : field.required
              ? z.string()
              : z.string().optional(),
      ])
    ),
  })
)

const workflowSchema = z.object({
  steps: z.array(z.union(stepSchemas)),
  note: z
    .string()
    .describe(
      "One short sentence for the user: what you built or changed, and anything in the request you could not do."
    ),
})

function stepTypeGuide() {
  return actionTypes
    .map((type) => {
      const def = nodeCatalog[type]
      const fields = def.fields
        .map(
          (field) =>
            `${field.key}${
              field.options
                ? ` (one of ${field.options.join(", ")})`
                : field.required
                  ? " (required)"
                  : " (optional)"
            }`
        )
        .join(", ")
      const outputs = def.outputs.map((output) => output.key).join(", ")
      return `- ${type} ("${def.label}"): ${def.description}\n  Fields: ${fields}. Outputs: ${outputs}.`
    })
    .join("\n")
}

const BUILDER_SYSTEM = `You build browser-automation workflows for Sentra. A workflow is a list of steps that run in order, starting from a trigger whose id is "${TRIGGER_ID}". Never list the trigger itself.

Step types:
${stepTypeGuide()}

Rules:
- Use only these step types and only the fields listed for each type.
- A page must be opened with open-url before act, extract, observe or agent can work. Give the most direct URL you know, including search or listing URLs, instead of clicking through a site.
- An act step does exactly one thing. Split "type X and press search" into two act steps.
- Use extract to read data. When the user wants a list or several values, add "fields" so the result is a table.
- Use transform to summarize, translate, classify or reformat an earlier output. It cannot see the page.
- Use agent only for an open-ended goal that can't be written as steps. It is slow and expensive.
- Use http-request to call an API or fetch a URL as data; it needs no open-url and cannot see the browser's page. An http-request with method POST, PUT or PATCH must have a body: the data to send, usually an earlier step's output such as {{Get prices.extraction}}. Use screenshot only after a page is open. Use wait only when the user asks for a pause.
- Use slack or discord to post a message and google-sheets to add rows to a spreadsheet; its rows field is almost always the {{…extraction}} of an extract step with fields.
- Never invent a webhook URL, API key or spreadsheet link. If the request doesn't give one, write a clear placeholder such as "https://hooks.slack.com/services/YOUR/WEBHOOK/URL" and mention it in the note. A field shown as "${SECRET_MASK}" holds a secret you can't see: copy it as it is to keep it.
- A field can include the output of an earlier step as {{Step title.output}}, for example {{Get prices.extraction}}. The step must run earlier and the output must be one listed for its type. An email body or a transform input almost always needs one.
- Titles are short, unique, and contain no braces or dots.
- At most ${MAX_AI_STEPS} steps. Prefer the fewest steps that do the job.
- Workflows are started by hand. Schedules ("every morning"), webhooks, loops and conditions are not available: build the rest and say so in the note.
- Never invent email addresses, logins or passwords. If the request doesn't give one, leave a clear placeholder such as "you@example.com" and mention it in the note.

When the workflow already has steps, you are editing it: return the complete list of steps as it should be afterwards. Copy the steps that don't need to change exactly as they are, with the same id, title and fields. If a renamed step is referenced elsewhere, update those references.`

// The union's members are built from the registry, so their fields aren't
// known to TypeScript: a step is read as a loose record.
type BuilderStep = Record<string, unknown>
type BuilderOutput = { steps: BuilderStep[]; note: string }

const text = (value: unknown) => (typeof value === "string" ? value : "")

// The model's step (its fields at the top level) → ProposedStep.
function toProposedSteps(steps: BuilderStep[]): ProposedStep[] {
  return steps.map((step) => {
    const def = nodeCatalog[text(step.type)]
    // Every field but the Extract columns is a string, whatever edits it.
    const textFields = (def?.fields ?? []).filter(
      (field) => field.input !== "fields"
    )
    return {
      id: text(step.id),
      type: text(step.type),
      title: text(step.title),
      after: Array.isArray(step.after) ? step.after.map(text) : [],
      values: Object.fromEntries(
        textFields
          .filter((field) => typeof step[field.key] === "string")
          .map((field) => [field.key, step[field.key] as string])
      ),
      fields: Array.isArray(step.fields)
        ? (step.fields as ProposedStep["fields"])
        : undefined,
    }
  })
}

// ProposedStep → the model's shape, for showing it the current workflow.
function toFlatSteps(steps: ProposedStep[]) {
  return steps.map(({ values, ...step }) => ({ ...step, ...values }))
}

export type ProposedWorkflow = {
  graph: WorkflowGraph
  change: GraphChange
  note: string
}

// Asks the AI to build (or edit) the workflow, checks the answer against the
// node catalog, and gives the AI one chance to repair what the check found.
export async function proposeWorkflow(
  request: string,
  current: WorkflowGraph
): Promise<ProposedWorkflow | { issues: string[] } | { message: string }> {
  // The AI would hand the steps back without their Condition and Loop, and
  // with no way to say which output each one hangs off.
  if (hasBranches(current, nodeCatalog)) {
    return {
      message:
        "AI can't edit a workflow that has a Condition or a Loop yet. Change those steps by hand.",
    }
  }

  const model = getAiModel()
  const existing = describeGraph(current, nodeCatalog).steps
  const prompt =
    (existing.length > 0
      ? `The workflow now:\n${JSON.stringify(toFlatSteps(existing), null, 2)}\n\nChange it as follows:\n`
      : "Build a workflow for this request:\n") + request

  const check = (output: BuilderOutput) =>
    buildGraph({
      steps: toProposedSteps(output.steps),
      catalog: nodeCatalog,
      current,
      newId: () => crypto.randomUUID(),
    })

  const ask = async (text: string): Promise<BuilderOutput> => {
    const { object } = await generateObject({
      model,
      schema: workflowSchema,
      system: BUILDER_SYSTEM,
      prompt: text,
      // An answer that runs away is cut off here (and then isn't valid JSON).
      maxOutputTokens: 4000,
      // A busy provider answers 503 (retried with a growing pause) or leaves
      // the request hanging. This is the limit for all attempts together.
      abortSignal: AbortSignal.timeout(90_000),
      maxRetries: 4,
    })
    return object as BuilderOutput
  }

  let output: BuilderOutput
  try {
    output = await ask(prompt)
  } catch (error) {
    // Cut off or not JSON: worth one more try. Anything else is the provider.
    if (!NoObjectGeneratedError.isInstance(error)) throw error
    output = await ask(prompt)
  }
  let result = check(output)

  if (result.issues.length > 0) {
    output = await ask(
      `${prompt}\n\nYour previous answer:\n${JSON.stringify(output, null, 2)}\n\n` +
        `It has these problems:\n${result.issues.map((issue) => `- ${issue}`).join("\n")}\n\n` +
        "Return the complete corrected workflow."
    )
    result = check(output)
    if (result.issues.length > 0) return { issues: result.issues }
  }

  return {
    graph: result.graph,
    change: result.change,
    note: output.note.trim(),
  }
}

// ---------------------------------------------------------------------------
// Fix with AI
// ---------------------------------------------------------------------------

const FIX_SYSTEM = `You repair one failed step of a browser-automation workflow in Sentra. You are given the step, its error, what the earlier steps did and, when there is one, a screenshot of the page as the failed step left it. Work out why the step failed and rewrite its fields so that it works on the next run.

Rules:
- You can only change this step's own fields. If that can't fix the failure (the site is down or blocks automation, a login or captcha is needed, a key or email setup is missing, the AI provider was busy, an earlier step went wrong, or a step is missing), set fixable to false and say in the explanation what the user should do instead.
- Return only the fields you change, each with its complete new value. Leave the others out.
- Keep {{Step title.output}} references as they are unless one of them is the cause.
- An act step does exactly one thing. Make its instruction specific to what the screenshot shows: name the visible text of the button, link or input.
- An extract or observe instruction should describe what is actually on the page.
- For a wrong URL, give the corrected full URL.
- The explanation is one or two short, plain sentences: the cause, then what you changed. No apologies.`

type StepSummary = {
  title: string
  type: string
  fields: Record<string, string>
  output?: string
}

export type FixProposal = {
  fixable: boolean
  explanation: string
  // The new value of each field the AI changed, keyed like the node's values.
  values: Record<string, string>
}

// Asks the AI how to repair a failed step. `screenshot` is a base64 JPEG.
export async function proposeStepFix({
  type,
  title,
  values,
  resolvedValues,
  error,
  earlierErrors,
  before,
  screenshot,
}: {
  type: string
  title: string
  values: Record<string, string>
  resolvedValues: Record<string, string>
  error: string
  earlierErrors: string[]
  before: StepSummary[]
  screenshot?: string
}): Promise<FixProposal> {
  const def = nodeCatalog[type]
  // The AI rewrites text fields only, and never a secret (it can't see one).
  const textFields = def.fields.filter((field) => !field.input && !field.secret)
  const hasFields = def.fields.some((field) => field.input === "fields")
  // Secrets (webhook URLs, API keys) are masked in everything the AI reads.
  const masked = (stepType: string, fieldValues: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(fieldValues).map(([key, value]) => [
        key,
        value &&
        nodeCatalog[stepType]?.fields.find((field) => field.key === key)?.secret
          ? SECRET_MASK
          : value,
      ])
    )
  values = masked(type, values)
  resolvedValues = masked(type, resolvedValues)
  before = before.map((step) => ({
    ...step,
    fields: masked(step.type, step.fields),
  }))

  const schema = z.object({
    fixable: z
      .boolean()
      .describe("Whether changing this step's fields can fix the failure."),
    explanation: z.string(),
    ...Object.fromEntries(
      textFields.map((field) => [field.key, z.string().optional()])
    ),
    ...(hasFields ? { fields: fieldsSchema } : {}),
  })

  const readable = (fieldValues: Record<string, string>) =>
    Object.fromEntries(
      def.fields.map((field) => [
        field.key,
        field.input === "fields"
          ? parseExtractFields(fieldValues[field.key])
          : (fieldValues[field.key] ?? ""),
      ])
    )
  const hasReferences =
    JSON.stringify(values) !== JSON.stringify(resolvedValues)

  const details = [
    `Step type: ${type} ("${def.label}"). ${def.description}`,
    `Its fields: ${def.fields.map((field) => `${field.key}${field.required ? " (required)" : ""}`).join(", ")}.`,
    `The failed step, "${title}":\n${JSON.stringify(readable(values), null, 2)}`,
    hasReferences
      ? `The same fields as they ran, with references filled in:\n${JSON.stringify(readable(resolvedValues), null, 2)}`
      : "",
    `Error: ${error}`,
    earlierErrors.length > 0
      ? `Earlier attempts of this step failed with:\n${earlierErrors.map((message) => `- ${message}`).join("\n")}`
      : "",
    before.length > 0
      ? `Steps that ran before it, in order:\n${JSON.stringify(before, null, 2)}`
      : "It is the first step after the trigger.",
    screenshot
      ? "The screenshot shows the page as this step left it."
      : "There is no screenshot for this step.",
  ]
    .filter(Boolean)
    .join("\n\n")

  const { object } = await generateObject({
    model: getAiModel(),
    schema,
    system: FIX_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: details },
          ...(screenshot
            ? [
                {
                  type: "image" as const,
                  image: Buffer.from(screenshot, "base64"),
                  mediaType: "image/jpeg",
                },
              ]
            : []),
        ],
      },
    ],
    maxOutputTokens: 1500,
    abortSignal: AbortSignal.timeout(90_000),
    maxRetries: 4,
  })

  const answer = object as Record<string, unknown>
  const proposed: Record<string, string> = {}
  for (const field of textFields) {
    const value = answer[field.key]
    if (typeof value === "string" && value.trim()) {
      proposed[field.key] = value.trim()
    }
  }
  if (hasFields && Array.isArray(answer.fields)) {
    proposed.fields = serializeExtractFields(
      parseExtractFields(JSON.stringify(answer.fields))
    )
  }

  return {
    fixable: answer.fixable === true,
    explanation: String(answer.explanation ?? "").trim(),
    values: proposed,
  }
}
