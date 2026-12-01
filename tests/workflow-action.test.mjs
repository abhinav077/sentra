import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const actionPath = new URL("../features/workflows/action.ts", import.meta.url)

test("workflow action creates an org workflow and redirects to it", async () => {
  const action = await readFile(actionPath, "utf8")

  assert.match(action, /^"use server"/)
  assert.match(action, /from "@clerk\/nextjs\/server"/)
  assert.match(action, /from "next\/cache"/)
  assert.match(action, /from "next\/navigation"/)
  assert.match(action, /from "\.\/data"/)
  assert.match(
    action,
    /export async function createWorkflowAction\(name: string\)/
  )
  assert.match(action, /const \{ orgId \} = await auth\(\)/)
  assert.match(action, /if \(!orgId\)/)
  assert.match(action, /from "\.\/nodes\/workflow-graph"/)
  assert.match(
    action,
    /await createWorkflow\(orgId, name, createStarterGraph\(\)\)/
  )
  assert.match(action, /revalidatePath\("\/workflows", "layout"\)/)
  assert.match(action, /redirect\(`\/workflows\/\$\{workflow\.id\}`\)/)
})

test("run workflow action triggers a tagged run and records it", async () => {
  const action = await readFile(actionPath, "utf8")

  assert.match(action, /import \{ runs, tasks \} from "@trigger\.dev\/sdk"/)
  assert.match(
    action,
    /export async function runWorkflowAction\([\s\S]*?validateWorkflow\(graph\)[\s\S]*?const handle = await tasks\.trigger<typeof runWorkflowTask>\(\s*"run-workflow"[\s\S]*?tags: \[`org:\$\{orgId\}`, `workflow:\$\{workflowId\}`\][\s\S]*?insertRun\([\s\S]*?return \{ ok: true, runId: handle\.id \}/
  )
})
