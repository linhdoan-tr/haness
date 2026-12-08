ALTER TABLE "agent_task_run_steps" ADD COLUMN "evidence" jsonb;--> statement-breakpoint
ALTER TABLE "agent_task_runs" ADD COLUMN "execution" jsonb;--> statement-breakpoint
ALTER TABLE "agent_task_runs" ADD COLUMN "lease_owner" text;--> statement-breakpoint
ALTER TABLE "agent_task_runs" ADD COLUMN "lease_expires_at" timestamp with time zone;