CREATE TABLE "kiro_user_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"auth_token_encrypted" text NOT NULL,
	"sso_token_encrypted" text,
	"profile_arn" text,
	"region" text,
	"account_label" text,
	"status" text DEFAULT 'unverified' NOT NULL,
	"last_error" text,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kiro_user_connections" ADD CONSTRAINT "kiro_user_connections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kiro_user_connections_user_uq" ON "kiro_user_connections" USING btree ("user_id");