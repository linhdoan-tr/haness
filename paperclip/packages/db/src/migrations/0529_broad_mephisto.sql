CREATE TABLE "project_workspace_profile_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"change_summary" text,
	"published_by_type" text NOT NULL,
	"published_by_id" text,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_workspace_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"profile_key" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"current_published_version" integer,
	"draft_config" jsonb,
	"draft_revision" integer DEFAULT 1 NOT NULL,
	"draft_base_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_profile_versions_profile_version_uq" ON "project_workspace_profile_versions" USING btree ("profile_id","version");--> statement-breakpoint
CREATE INDEX "project_workspace_profile_versions_company_project_profile_idx" ON "project_workspace_profile_versions" USING btree ("company_id","project_id","profile_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_profiles_key_uq" ON "project_workspace_profiles" USING btree ("company_id","project_id","profile_key");--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_profiles_company_project_id_uq" ON "project_workspace_profiles" USING btree ("company_id","project_id","id");--> statement-breakpoint
CREATE INDEX "project_workspace_profiles_company_project_idx" ON "project_workspace_profiles" USING btree ("company_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_workspace_profiles_primary_project_uq" ON "project_workspace_profiles" USING btree ("project_id") WHERE "project_workspace_profiles"."is_primary" = true;--> statement-breakpoint
ALTER TABLE "project_workspace_profile_versions" ADD CONSTRAINT "project_workspace_profile_versions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_profile_versions" ADD CONSTRAINT "project_workspace_profile_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_profile_versions" ADD CONSTRAINT "project_workspace_profile_versions_profile_id_project_workspace_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."project_workspace_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_profile_versions" ADD CONSTRAINT "project_workspace_profile_versions_company_project_profile_fk" FOREIGN KEY ("company_id","project_id","profile_id") REFERENCES "public"."project_workspace_profiles"("company_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_profiles" ADD CONSTRAINT "project_workspace_profiles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_profiles" ADD CONSTRAINT "project_workspace_profiles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workspace_profiles" ADD CONSTRAINT "project_workspace_profiles_company_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;
