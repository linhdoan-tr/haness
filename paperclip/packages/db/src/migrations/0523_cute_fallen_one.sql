ALTER TABLE "agent_task_run_steps" ADD COLUMN "spawned_tasks" jsonb;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "spawned_by_run_id" uuid;