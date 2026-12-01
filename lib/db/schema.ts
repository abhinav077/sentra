import type { Action } from "@browserbasehq/stagehand"
import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"

import type { RunState } from "@/features/workflows/lib/execution"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"

export const workflows = pgTable("workflows", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: text("org_id").notNull(),
  name: text("name").notNull(),
  graph: jsonb("graph").$type<WorkflowGraph>(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
})

export type Workflow = typeof workflows.$inferSelect

export type WorkflowRunStatus = "running" | "completed" | "failed" | "stopped"

// One row per run. Inserted when the run is triggered, completed by the task
// when it ends. Used for history, usage limits and costs.
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    // The Trigger.dev run ID (run_…).
    id: text("id").primaryKey(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull(),
    triggeredBy: text("triggered_by"),
    status: text("status").$type<WorkflowRunStatus>().notNull(),
    browserProvider: text("browser_provider"),
    browserSessionId: text("browser_session_id"),
    state: jsonb("state").$type<RunState>(),
    error: text("error"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    browserSeconds: integer("browser_seconds").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    index("workflow_runs_workflow_idx").on(table.workflowId, table.startedAt),
    index("workflow_runs_org_idx").on(table.orgId, table.startedAt),
  ]
)

export type WorkflowRun = typeof workflowRuns.$inferSelect

// A JPEG of the page after each browser step, base64-encoded. Kept out of
// run metadata, which is capped at 256KB.
export const runScreenshots = pgTable(
  "run_screenshots",
  {
    runId: text("run_id")
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    image: text("image").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.nodeId] })]
)

// What an Act step resolved to (selector, method, arguments), so later runs can
// replay it without the AI. Keyed by the resolved instruction and the page it
// ran on, so editing the instruction or landing elsewhere starts fresh. A
// replay that breaks is repaired by the AI and written back ("healed").
export const stepCache = pgTable(
  "step_cache",
  {
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    cacheKey: text("cache_key").notNull(),
    actions: jsonb("actions").$type<Action[]>().notNull(),
    hits: integer("hits").notNull().default(0),
    heals: integer("heals").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.nodeId, table.cacheKey] }),
  ]
)

export type StepCacheEntry = typeof stepCache.$inferSelect
