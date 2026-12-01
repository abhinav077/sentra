import type { Action } from "@browserbasehq/stagehand"
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import type {
  RunInputs,
  RunState,
  RunTrigger,
} from "@/features/workflows/lib/execution"
import type { NotificationSettings } from "@/features/workflows/lib/notifications"
import type { WorkflowGraph } from "@/features/workflows/nodes/workflow-graph"

export const workflows = pgTable("workflows", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: text("org_id").notNull(),
  name: text("name").notNull(),
  graph: jsonb("graph").$type<WorkflowGraph>(),
  // Schedule: a cron expression in a timezone. triggerScheduleId is the
  // Trigger.dev schedule that fires it (set while the schedule is on).
  scheduleCron: text("schedule_cron"),
  scheduleTimezone: text("schedule_timezone"),
  scheduleEnabled: boolean("schedule_enabled").notNull().default(false),
  triggerScheduleId: text("trigger_schedule_id"),
  // The secret in the workflow's webhook URL. Null while the webhook is off.
  webhookToken: text("webhook_token").unique(),
  // Who to tell when a run ends.
  notifications: jsonb("notifications").$type<NotificationSettings>(),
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
    // What started the run, and the input values it was started with.
    trigger: text("trigger").$type<RunTrigger>().notNull().default("manual"),
    inputs: jsonb("inputs").$type<RunInputs>(),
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

// A saved copy of a workflow's graph that it can be restored to.
export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull(),
    label: text("label"),
    // "manual" = saved by a person, "auto" = saved by the app (before a
    // restore, an AI edit…), "restore" = the result of restoring a version.
    source: text("source")
      .$type<"manual" | "auto" | "restore">()
      .notNull()
      .default("manual"),
    graph: jsonb("graph").$type<WorkflowGraph>().notNull(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("workflow_versions_workflow_idx").on(
      table.workflowId,
      table.createdAt
    ),
  ]
)

export type WorkflowVersion = typeof workflowVersions.$inferSelect

// A public, read-only link to a workflow (and one of its runs). The token is
// the secret in the URL; deleting the row turns the link off.
export const workflowShares = pgTable("workflow_shares", {
  token: text("token").primaryKey(),
  workflowId: uuid("workflow_id")
    .notNull()
    .unique()
    .references(() => workflows.id, { onDelete: "cascade" }),
  orgId: text("org_id").notNull(),
  // The run whose result and replay the link shows. Null = the latest run.
  runId: text("run_id").references(() => workflowRuns.id, {
    onDelete: "set null",
  }),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export type WorkflowShare = typeof workflowShares.$inferSelect

// A site login an org has saved for its workflows. The password is encrypted
// with lib/secrets.ts and only decrypted inside a run.
export const savedLogins = pgTable(
  "saved_logins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    name: text("name").notNull(),
    loginUrl: text("login_url").notNull(),
    username: text("username").notNull(),
    password: text("password").notNull(),
    // The Browserbase context (or local profile) that keeps this login's
    // cookies between runs.
    browserContextId: text("browser_context_id"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at"),
  },
  (table) => [unique("saved_logins_org_name").on(table.orgId, table.name)]
)

export type SavedLogin = typeof savedLogins.$inferSelect

// Request counters for rate limiting: one row per key (e.g. "ai:org_123"),
// counting requests since windowStart.
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: timestamp("window_start").defaultNow().notNull(),
  count: integer("count").notNull().default(0),
})
