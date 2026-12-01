CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp DEFAULT now() NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_logins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"login_url" text NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"browser_context_id" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"last_used_at" timestamp,
	CONSTRAINT "saved_logins_org_name" UNIQUE("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "workflow_shares" (
	"token" text PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"org_id" text NOT NULL,
	"run_id" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_shares_workflow_id_unique" UNIQUE("workflow_id")
);
--> statement-breakpoint
CREATE TABLE "workflow_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workflow_id" uuid NOT NULL,
	"org_id" text NOT NULL,
	"label" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"graph" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "trigger" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "inputs" jsonb;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "schedule_cron" text;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "schedule_timezone" text;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "schedule_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "trigger_schedule_id" text;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "webhook_token" text;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "notifications" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_shares" ADD CONSTRAINT "workflow_shares_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_shares" ADD CONSTRAINT "workflow_shares_run_id_workflow_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_versions_workflow_idx" ON "workflow_versions" USING btree ("workflow_id","created_at");--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_webhook_token_unique" UNIQUE("webhook_token");