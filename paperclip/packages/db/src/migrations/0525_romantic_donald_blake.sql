ALTER TABLE "agent_task_run_steps" ADD COLUMN "clarifications" jsonb;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "depends_on_task_ids" jsonb;