CREATE TABLE "knowledge_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"title" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"folder_id" uuid,
	"format" text DEFAULT 'markdown' NOT NULL,
	"body" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rag_ingest_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"knowledge_document_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"revision_id" text,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	"last_indexed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rag_ingest_state" ADD CONSTRAINT "rag_ingest_state_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rag_ingest_state" ADD CONSTRAINT "rag_ingest_state_knowledge_document_id_knowledge_documents_id_fk" FOREIGN KEY ("knowledge_document_id") REFERENCES "public"."knowledge_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_documents_company_updated_idx" ON "knowledge_documents" USING btree ("company_id","updated_at");--> statement-breakpoint
CREATE INDEX "knowledge_documents_title_search_idx" ON "knowledge_documents" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "rag_ingest_state_document_uq" ON "rag_ingest_state" USING btree ("knowledge_document_id");--> statement-breakpoint
CREATE INDEX "rag_ingest_state_company_status_idx" ON "rag_ingest_state" USING btree ("company_id","status");