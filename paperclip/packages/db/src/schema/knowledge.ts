import { pgTable, uuid, text, integer, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

/**
 * Knowledge "Second Brain" documents: a company-scoped library of free-form
 * documents users curate for retrieval (RAG). Separate from issue/case/plan
 * `documents` (which are a shared primitive owned by those features); this table
 * owns the body directly and is the ingest source for the rag-service.
 *
 * `contentHash` is a stable digest of (title + body); it doubles as the
 * `revisionId` sent to rag-service so re-ingest is idempotent (unchanged content
 * → same hash → skipped).
 */
export const knowledgeDocuments = pgTable(
  "knowledge_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    title: text("title"),
    source: text("source").notNull().default("manual"),
    folderId: uuid("folder_id"),
    format: text("format").notNull().default("markdown"),
    body: text("body").notNull(),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    contentHash: text("content_hash").notNull(),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyUpdatedIdx: index("knowledge_documents_company_updated_idx").on(table.companyId, table.updatedAt),
    titleSearchIdx: index("knowledge_documents_title_search_idx").using("gin", table.title.op("gin_trgm_ops")),
  }),
);

/**
 * Per-knowledge-document ingest state against the rag-service / vector store.
 * One row per document. `revisionId` records the contentHash last indexed so the
 * UI can show "stale" when the document changed since its last index.
 */
export const ragIngestState = pgTable(
  "rag_ingest_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    knowledgeDocumentId: uuid("knowledge_document_id")
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: "cascade" }),
    // pending | indexing | indexed | failed | stale
    status: text("status").notNull().default("pending"),
    revisionId: text("revision_id"),
    chunkCount: integer("chunk_count").notNull().default(0),
    error: text("error"),
    lastIndexedAt: timestamp("last_indexed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    documentUq: uniqueIndex("rag_ingest_state_document_uq").on(table.knowledgeDocumentId),
    companyStatusIdx: index("rag_ingest_state_company_status_idx").on(table.companyId, table.status),
  }),
);
