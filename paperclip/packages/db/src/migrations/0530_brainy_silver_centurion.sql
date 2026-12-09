CREATE TABLE "project_workspace_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"draft_revision" integer NOT NULL,
	"base_version" integer,
	"config_hash" text NOT NULL,
	"config" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" text NOT NULL,
	"reviewed_by" text,
	"reason" text NOT NULL,
	"review_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "project_workspace_context_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"requester" text NOT NULL,
	"hash" text NOT NULL,
	"auth_epoch" integer NOT NULL,
	"manifest" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_workspace_execution_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"requester" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_workspace_security" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"auth_epoch" integer DEFAULT 1 NOT NULL,
	"revoked_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_workspace_changes" ADD CONSTRAINT "project_workspace_changes_company_id_project_id_profile_id_project_workspace_profiles_company_id_project_id_id_fk" FOREIGN KEY ("company_id","project_id","profile_id") REFERENCES "public"."project_workspace_profiles"("company_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_context_snapshots" ADD CONSTRAINT "project_workspace_context_snapshots_company_id_project_id_profile_id_project_workspace_profiles_company_id_project_id_id_fk" FOREIGN KEY ("company_id","project_id","profile_id") REFERENCES "public"."project_workspace_profiles"("company_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_context_snapshots" ADD CONSTRAINT "project_workspace_context_snapshots_profile_id_version_project_workspace_profile_versions_profile_id_version_fk" FOREIGN KEY ("profile_id","version") REFERENCES "public"."project_workspace_profile_versions"("profile_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_execution_requests" ADD CONSTRAINT "project_workspace_execution_requests_task_id_agent_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."agent_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_execution_requests" ADD CONSTRAINT "project_workspace_execution_requests_run_id_agent_task_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_task_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_execution_requests" ADD CONSTRAINT "project_workspace_execution_requests_company_id_project_id_projects_company_id_id_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_security" ADD CONSTRAINT "project_workspace_security_company_id_project_id_projects_company_id_id_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_workspace_changes_profile_idx" ON "project_workspace_changes" USING btree ("company_id","project_id","profile_id","created_at");--> statement-breakpoint
CREATE INDEX "project_workspace_context_snapshots_project_idx" ON "project_workspace_context_snapshots" USING btree ("company_id","project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_context_snapshots_id_hash_uq" ON "project_workspace_context_snapshots" USING btree ("id","hash");--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_execution_requests_key_uq" ON "project_workspace_execution_requests" USING btree ("company_id","requester","idempotency_key");