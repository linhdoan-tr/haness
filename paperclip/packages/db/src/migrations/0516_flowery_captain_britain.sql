CREATE TABLE "gitlab_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"base_url" text NOT NULL,
	"encrypted_token" text NOT NULL,
	"account_name" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_gitlab_repos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"gitlab_project_id" text NOT NULL,
	"path_with_namespace" text NOT NULL,
	"name" text NOT NULL,
	"web_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gitlab_connections" ADD CONSTRAINT "gitlab_connections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_gitlab_repos" ADD CONSTRAINT "project_gitlab_repos_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_gitlab_repos" ADD CONSTRAINT "project_gitlab_repos_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gitlab_connections_company_uq" ON "gitlab_connections" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_gitlab_repos_project_repo_uq" ON "project_gitlab_repos" USING btree ("project_id","gitlab_project_id");--> statement-breakpoint
CREATE INDEX "project_gitlab_repos_project_idx" ON "project_gitlab_repos" USING btree ("project_id");