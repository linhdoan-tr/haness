ALTER TABLE "agent_task_run_steps" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
-- NOT VALID: the column is brand new (every existing row is NULL), so skip the
-- validating table scan that would block writes while the previous release runs.
ALTER TABLE "agent_task_run_steps" ADD CONSTRAINT "agent_task_run_steps_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action NOT VALID;