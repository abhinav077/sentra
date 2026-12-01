import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const appSidebarPath = new URL("../components/app-sidebar.tsx", import.meta.url)
const workflowNavPath = new URL(
  "../features/workflows/components/workflow-nav.tsx",
  import.meta.url
)
const workflowShellPath = new URL(
  "../features/workflows/components/workflow-shell.tsx",
  import.meta.url
)
const rightSidebarPath = new URL(
  "../features/workflows/components/right-sidebar.tsx",
  import.meta.url
)
const runContextPath = new URL(
  "../features/workflows/components/run-context.tsx",
  import.meta.url
)
const canvasPath = new URL(
  "../features/workflows/components/canvas.tsx",
  import.meta.url
)
const workflowPagePath = new URL(
  "../app/(dashboard)/workflows/[id]/page.tsx",
  import.meta.url
)

test("sidebar loads workflows for the active organization", async () => {
  const appSidebar = await readFile(appSidebarPath, "utf8")

  assert.match(appSidebar, /from "@clerk\/nextjs\/server"/)
  assert.match(appSidebar, /from "@\/features\/workflows\/data"/)
  assert.match(appSidebar, /from "@\/features\/workflows\/action"/)
  assert.match(appSidebar, /const \{ orgId \} = await auth\(\)/)
  assert.match(
    appSidebar,
    /const workflows = orgId \? await listWorkflows\(orgId\) : \[\]/
  )
  assert.match(
    appSidebar,
    /<WorkflowNav\s+workflows=\{workflows\}\s+createWorkflow=\{createWorkflowAction\}\s+\/>/
  )
})

test("workflow nav links database workflows and marks the current one active", async () => {
  const workflowNav = await readFile(workflowNavPath, "utf8")

  assert.match(workflowNav, /workflows: Workflow\[\]/)
  assert.match(workflowNav, /createWorkflow: \(name: string\) => Promise<void>/)
  assert.match(workflowNav, /import Link from "next\/link"/)
  assert.match(workflowNav, /import \{ usePathname \} from "next\/navigation"/)
  assert.match(workflowNav, /from "@\/features\/workflows\/lib\/generate-slug"/)
  assert.match(workflowNav, /const name = generateSlug\(\)/)
  assert.match(workflowNav, /createWorkflow\(name\)/)
  assert.match(workflowNav, /const pathname = usePathname\(\)/)
  assert.match(
    workflowNav,
    /const isActive = pathname === `\/workflows\/\$\{workflow\.id\}`/
  )
  assert.match(workflowNav, /<SidebarMenuButton asChild isActive=\{isActive\}>/)
  assert.match(workflowNav, /<Link href=\{`\/workflows\/\$\{workflow\.id\}`\}>/)
  assert.match(workflowNav, /workflow\.id/)
  assert.match(workflowNav, /workflow\.name/)
  assert.doesNotMatch(workflowNav, /const workflows = \[/)
  assert.doesNotMatch(workflowNav, /activeWorkflow|setActiveWorkflow/)
})

test("workflow page renders the rem-sized editor shell", async () => {
  const [workflowShell, workflowPage, rightSidebar, canvas, runContext] =
    await Promise.all([
      readFile(workflowShellPath, "utf8"),
      readFile(workflowPagePath, "utf8"),
      readFile(rightSidebarPath, "utf8"),
      readFile(canvasPath, "utf8"),
      readFile(runContextPath, "utf8"),
    ])

  assert.match(workflowShell, /"use client"/)
  assert.match(workflowShell, /from "@\/components\/ui\/resizable"/)
  assert.match(workflowShell, /orientation="horizontal"/)
  assert.match(workflowShell, /className="flex size-full min-h-0 flex-col"/)
  assert.match(workflowShell, /minSize="30rem"/)
  assert.match(workflowShell, /orientation="vertical"/)
  assert.match(workflowShell, /defaultSize="12rem"/)
  assert.match(workflowShell, /minSize="6rem"/)
  assert.match(rightSidebar, /defaultSize="16rem"/)
  assert.match(rightSidebar, /minSize="14rem"/)
  assert.match(rightSidebar, /maxSize="36rem"/)
  assert.match(workflowShell, /import \{ Canvas \} from "\.\/canvas"/)
  assert.match(workflowShell, /<Canvas\s+initialGraph=\{initialGraph\}/)
  assert.match(workflowShell, /<LogsPanel \/>/)
  assert.match(workflowShell, /<RunProvider\s+workflowId=\{workflowId\}\s+accessToken=\{runsToken\}/)
  assert.match(workflowShell, /<RightSidebar workflowId=\{workflowId\} \/>/)
  assert.match(rightSidebar, /^"use client"/)
  assert.match(rightSidebar, /useRun\(\)/)
  assert.match(runContext, /useRealtimeRunsWithTag/)
  assert.match(runContext, /runWorkflowAction/)
  assert.match(runContext, /status/)
  assert.match(canvas, /minSize="18rem"/)
  assert.match(canvas, /initialGraph: WorkflowGraph/)
  assert.match(
    workflowPage,
    /import \{ WorkflowShell \} from "@\/features\/workflows\/components\/workflow-shell"/
  )
  assert.match(workflowPage, /from "@clerk\/nextjs\/server"/)
  assert.match(workflowPage, /getWorkflow\(orgId, id\)/)
  assert.match(workflowShell, /initialGraph: WorkflowGraph/)
  assert.match(
    workflowPage,
    /initialGraph=\{getWorkflowGraph\(workflow\.graph\)\}/
  )
})
