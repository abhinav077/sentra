import { inputsForRun } from "@/features/workflows/lib/run-inputs"
import { validateWorkflow } from "@/features/workflows/lib/validate"
import {
  looksLikeWebhookToken,
  MAX_WEBHOOK_BODY_BYTES,
  parseWebhookBody,
} from "@/features/workflows/lib/webhook"
import { startWorkflowRun } from "@/features/workflows/start-run"
import { getWorkflowByWebhookToken } from "@/features/workflows/triggers"
import { rateLimit, rateLimitMessage } from "@/lib/rate-limit"

// A workflow's webhook: POST here to start a run. The token in the URL is the
// only credential (this route is outside Clerk, see proxy.ts), so an unknown
// token learns nothing but "not found".
//
// The body is optional: a JSON object whose keys are the workflow's input
// names. Answers 202 with the run's ID; the run itself happens in the
// background.

function reply(status: number, body: object, headers?: HeadersInit) {
  return Response.json(body, { status, headers })
}

// The request body as text, or undefined when it is larger than the cap.
// Read in chunks so an oversized body is dropped without being buffered.
async function readBody(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_WEBHOOK_BODY_BYTES) {
    return undefined
  }
  if (!request.body) return ""

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_WEBHOOK_BODY_BYTES) {
      await reader.cancel().catch(() => undefined)
      return undefined
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params
  const workflow = looksLikeWebhookToken(token)
    ? await getWorkflowByWebhookToken(token)
    : undefined
  if (!workflow) {
    return reply(404, { error: "This webhook doesn't exist." })
  }

  // Counted per workflow, so a new URL doesn't reset the count.
  const limited = await rateLimit("webhook", workflow.id)
  if (!limited.ok) {
    return reply(
      429,
      { error: rateLimitMessage(limited) },
      { "Retry-After": String(limited.retryAfterSeconds) }
    )
  }

  const text = await readBody(request)
  if (text === undefined) {
    return reply(413, {
      error: `The request body is too large. Keep it under ${MAX_WEBHOOK_BODY_BYTES / 1024} KB.`,
    })
  }
  const body = parseWebhookBody(text)
  if (!body.ok) return reply(400, { error: body.message })

  // The workflow as it was last saved: nobody has the canvas open here.
  const graph = workflow.graph
  const issues = graph
    ? validateWorkflow(graph)
    : [{ message: "The workflow has no steps yet." }]
  if (!graph || issues.length > 0) {
    return reply(422, {
      error: "This workflow can't run yet. Fix it in the editor first.",
      issues: issues.map((issue) => issue.message),
    })
  }

  const inputs = inputsForRun(graph, body.values)
  if (!inputs.ok) return reply(400, { error: inputs.message })

  try {
    const started = await startWorkflowRun({
      workflowId: workflow.id,
      orgId: workflow.orgId,
      graph,
      trigger: "webhook",
      inputs: inputs.inputs,
    })
    // The org's plan doesn't allow another run right now.
    if (!started.ok) return reply(429, { error: started.message })

    return reply(202, { runId: started.runId })
  } catch (error) {
    console.error("Webhook: could not start the run", error)
    return reply(500, {
      error: "The run couldn't be started. Try again in a moment.",
    })
  }
}
