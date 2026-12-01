// Walks a workflow's steps: the main flow in order, the branch a condition
// didn't take skipped, a loop's steps once per item. Whatever a step needs
// from outside (running it, the browser, the database) comes in through
// hooks, so this file has no SDK imports and the unit tests can run it.

import {
  itemLabel,
  limitLoopItems,
  loopItemOutputs,
  parseLoopItems,
} from "../../features/workflows/lib/control-flow.ts"
import {
  compactValue,
  indexGraph,
  isStepLive,
  resolveTemplate,
  type RunLimits,
  type RunPlan,
  type RunState,
  type SkipReason,
  type StepOutcome,
  type StepPass,
  type StepState,
} from "../../features/workflows/lib/execution.ts"
import type { WorkflowGraph } from "../../features/workflows/nodes/workflow-graph"
import { StepInputError } from "./retry.ts"

type GraphNode = WorkflowGraph["nodes"][number]
type Output = Record<string, unknown>

export type WalkHooks = {
  // Runs a step with its fields filled in and returns its outputs. Throws
  // when the step fails.
  execute: (
    node: GraphNode,
    values: Record<string, string>,
    step: StepState
  ) => Promise<Output>
  // Before and after each step that is executed (not the Loop step itself,
  // which only repeats others).
  started?: (node: GraphNode, step: StepState) => Promise<void> | void
  finished?: (node: GraphNode, step: StepState) => Promise<void> | void
  // The state changed and should be shown.
  publish: () => void
}

// The most of one step's output the run log keeps (as JSON characters).
export const STEP_OUTPUT_CHARS = 50_000
// What all the passes of all the loops in a run may add to the run log.
const PASS_LOG_CHARS = 100_000
const PASS_OUTPUT_CHARS = { min: 120, max: 4000 }

// Every step waiting, with the steps a loop repeats marked as such.
export function createRunState(plan: RunPlan): RunState {
  return {
    order: plan.order,
    steps: Object.fromEntries(
      plan.order.map((id): [string, StepState] => [
        id,
        plan.loopOf[id]
          ? { status: "pending", loop: plan.loopOf[id] }
          : { status: "pending" },
      ])
    ),
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

// Forgets how the step went the last time (an earlier pass of a loop).
function reset(step: StepState) {
  for (const key of [
    "startedAt",
    "durationMs",
    "output",
    "error",
    "cache",
    "retries",
    "skipReason",
    "truncated",
    "hasScreenshot",
  ] as const) {
    delete step[key]
  }
}

function passRecord(step: StepState, maxChars: number): StepPass {
  const { value, truncated } = compactValue(step.output, maxChars)
  return {
    status: step.status,
    durationMs: step.durationMs,
    output: value,
    error: step.error?.slice(0, 500),
    truncated: truncated || step.truncated,
    skipReason: step.skipReason,
  }
}

// Runs the graph, updating `state` as it goes. A failed step fails the run:
// the steps after it are skipped. Returns the failure (if any) and every
// step's outputs by title.
export async function walkGraph({
  graph,
  plan,
  state,
  limits,
  hooks,
}: {
  graph: WorkflowGraph
  plan: RunPlan
  state: RunState
  limits?: RunLimits
  hooks: WalkHooks
}) {
  const index = indexGraph(graph)
  const outputs = new Map<string, Output>()
  const loopCount = Math.max(Object.keys(plan.bodies).length, 1)
  // Steps executed so far, held to the plan's cap (limits.maxSteps), and the
  // error that failed the run.
  const run = { executed: 0, failure: undefined as string | undefined }

  const countStep = () => {
    run.executed += 1
    if (limits && run.executed > limits.maxSteps) {
      throw new StepInputError(
        `This run reached its limit of ${limits.maxSteps} steps`
      )
    }
  }

  const resolve = (node: GraphNode) =>
    Object.fromEntries(
      Object.entries(node.data.values ?? {}).map(([key, value]) => [
        key,
        resolveTemplate(value, outputs),
      ])
    )

  const begin = (step: StepState) => {
    const startedAt = Date.now()
    reset(step)
    step.status = "running"
    step.startedAt = new Date(startedAt).toISOString()
    return startedAt
  }

  const skip = (id: string, reason?: SkipReason) => {
    const step = state.steps[id]
    reset(step)
    step.status = "skipped"
    if (reason) step.skipReason = reason
  }

  const keep = (step: StepState, output: Output) => {
    const kept = compactValue(output, STEP_OUTPUT_CHARS)
    step.output = kept.value
    if (kept.truncated) step.truncated = true
  }

  // One step, from "running" to its result. Returns its outputs, or
  // undefined when it failed.
  async function runStep(node: GraphNode, outcomes: Map<string, StepOutcome>) {
    const step = state.steps[node.id]
    const type: string = node.data.type
    const startedAt = begin(step)
    await hooks.started?.(node, step)
    hooks.publish()

    let output: Output | undefined
    try {
      countStep()
      if (type === "loop") {
        throw new StepInputError(
          "A loop inside another loop isn't supported yet"
        )
      }
      output = await hooks.execute(node, resolve(node), step)
      outputs.set(node.data.title, output)
      keep(step, output)
      step.status = "success"
      outcomes.set(node.id, {
        status: "success",
        branch:
          type === "condition" ? (output.result ? "true" : "false") : undefined,
      })
    } catch (error) {
      run.failure = messageOf(error)
      step.status = "failed"
      step.error = run.failure
      outcomes.set(node.id, { status: "failed" })
    } finally {
      step.durationMs = Date.now() - startedAt
    }

    await hooks.finished?.(node, step)
    hooks.publish()
    return output
  }

  // A Loop step: its body once per item, then on to "done".
  async function runLoop(node: GraphNode, outcomes: Map<string, StepOutcome>) {
    const step = state.steps[node.id]
    const title = node.data.title
    const body = plan.bodies[node.id] ?? []
    const startedAt = begin(step)
    hooks.publish()

    const fail = (message: string) => {
      run.failure = message
      step.status = "failed"
      step.error = message
      step.durationMs = Date.now() - startedAt
      outcomes.set(node.id, { status: "failed" })
      hooks.publish()
    }

    let items: unknown[]
    try {
      countStep()
      const values = resolve(node)
      const limited = limitLoopItems(
        parseLoopItems(values.items ?? ""),
        values.limit ?? ""
      )
      if ("error" in limited) throw new StepInputError(limited.error)
      items = limited.items
    } catch (error) {
      fail(messageOf(error))
      return
    }

    const total = items.length
    step.items = items.map((item) => itemLabel(item))
    // Each pass of each step gets an equal share of the log.
    const passChars = Math.min(
      PASS_OUTPUT_CHARS.max,
      Math.max(
        PASS_OUTPUT_CHARS.min,
        Math.floor(
          PASS_LOG_CHARS / loopCount / Math.max(total * body.length, 1)
        )
      )
    )
    // What the last step of each pass returned.
    const results: (Output | null)[] = []

    for (let pass = 0; pass < total; pass++) {
      const current = loopItemOutputs(items[pass], pass + 1)
      outputs.set(title, current)
      step.progress = { pass: pass + 1, total }
      step.output = compactValue(current, PASS_OUTPUT_CHARS.max).value

      const passOutcomes = new Map<string, StepOutcome>([
        [node.id, { status: "success", branch: "each" }],
      ])
      let last: Output | null = null
      for (const id of body) {
        if (run.failure) {
          skip(id)
        } else if (!isStepLive(index, id, passOutcomes)) {
          skip(id, "branch")
          passOutcomes.set(id, { status: "skipped" })
        } else {
          last = (await runStep(index.nodesById.get(id)!, passOutcomes)) ?? last
        }
        const memberStep = state.steps[id]
        memberStep.passes = [...(memberStep.passes ?? [])]
        memberStep.passes[pass] = passRecord(memberStep, passChars)
      }

      if (run.failure) {
        const failed = body.find((id) => state.steps[id].status === "failed")
        const where = failed
          ? ` at ${index.nodesById.get(failed)!.data.title}`
          : ""
        fail(`Pass ${pass + 1} of ${total} failed${where}: ${run.failure}`)
        return
      }
      results.push(last)
    }

    if (total === 0) for (const id of body) skip(id, "no-items")
    const output = { count: total, results }
    outputs.set(title, output)
    keep(step, output)
    delete step.progress
    step.status = "success"
    step.durationMs = Date.now() - startedAt
    outcomes.set(node.id, { status: "success", branch: "done" })
    hooks.publish()
  }

  const outcomes = new Map<string, StepOutcome>()
  for (const id of plan.main) {
    if (run.failure) break
    const node = index.nodesById.get(id)!
    if (!isStepLive(index, id, outcomes)) {
      skip(id, "branch")
      outcomes.set(id, { status: "skipped" })
      for (const member of plan.bodies[id] ?? []) skip(member, "branch")
      continue
    }
    if ((node.data.type as string) === "loop") await runLoop(node, outcomes)
    else await runStep(node, outcomes)
  }

  // Whatever is still waiting never got its turn: a step before it failed.
  for (const id of plan.order) {
    if (state.steps[id].status === "pending") skip(id)
  }
  hooks.publish()

  return { failure: run.failure, outputs }
}
