CREATE TABLE "step_cache" (
	"workflow_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"cache_key" text NOT NULL,
	"actions" jsonb NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"heals" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "step_cache_workflow_id_node_id_cache_key_pk" PRIMARY KEY("workflow_id","node_id","cache_key")
);
--> statement-breakpoint
ALTER TABLE "step_cache" ADD CONSTRAINT "step_cache_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;