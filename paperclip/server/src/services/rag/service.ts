import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { knowledgeDocuments, ragIngestState } from "@paperclipai/db";
import { ragClient, type SearchHit } from "./client.js";

/**
 * Knowledge "Second Brain" service: CRUD on company knowledge documents plus
 * orchestration of ingest/search against the standalone rag-service. All
 * operations are company-scoped by the caller (routes assert company access).
 *
 * Ingest runs best-effort in the background after a write; `rag_ingest_state`
 * tracks progress so the UI can show pending/indexed/failed/stale.
 */

function contentHash(title: string | null | undefined, body: string): string {
  return createHash("sha256").update(`${title ?? ""}\n${body}`).digest("hex");
}

export interface KnowledgeInput {
  title?: string | null;
  body: string;
  source?: string;
  folderId?: string | null;
  tags?: string[];
}

export interface KnowledgeSummary {
  id: string;
  title: string | null;
  source: string;
  folderId: string | null;
  tags: string[];
  updatedAt: Date;
  createdAt: Date;
  ingest: { status: string; chunkCount: number; lastIndexedAt: Date | null; stale: boolean; error: string | null };
}

export function knowledgeService(db: Db) {
  async function setState(
    knowledgeDocumentId: string,
    patch: Partial<typeof ragIngestState.$inferInsert>,
  ): Promise<void> {
    await db
      .update(ragIngestState)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(ragIngestState.knowledgeDocumentId, knowledgeDocumentId));
  }

  async function runIngest(
    companyId: string,
    doc: { id: string; title: string | null; body: string; source: string; folderId: string | null; tags: string[]; contentHash: string },
    force = false,
  ): Promise<void> {
    await setState(doc.id, { status: "indexing", error: null });
    try {
      const r = await ragClient.ingest(companyId, {
        documentId: doc.id,
        revisionId: doc.contentHash,
        title: doc.title ?? undefined,
        body: doc.body,
        source: doc.source,
        folderId: doc.folderId ?? undefined,
        tags: doc.tags,
        force,
      });
      await setState(doc.id, {
        status: "indexed",
        revisionId: doc.contentHash,
        chunkCount: r.chunkCount,
        error: null,
        lastIndexedAt: new Date(),
      });
    } catch (err) {
      await setState(doc.id, { status: "failed", error: String(err).slice(0, 500) });
    }
  }

  function summary(
    doc: typeof knowledgeDocuments.$inferSelect,
    state: typeof ragIngestState.$inferSelect | null,
  ): KnowledgeSummary {
    return {
      id: doc.id,
      title: doc.title,
      source: doc.source,
      folderId: doc.folderId,
      tags: doc.tags ?? [],
      updatedAt: doc.updatedAt,
      createdAt: doc.createdAt,
      ingest: {
        status: state?.status ?? "pending",
        chunkCount: state?.chunkCount ?? 0,
        lastIndexedAt: state?.lastIndexedAt ?? null,
        stale: !!state && state.revisionId !== doc.contentHash,
        error: state?.error ?? null,
      },
    };
  }

  return {
    list: async (companyId: string): Promise<KnowledgeSummary[]> => {
      const rows = await db
        .select({ doc: knowledgeDocuments, state: ragIngestState })
        .from(knowledgeDocuments)
        .leftJoin(ragIngestState, eq(ragIngestState.knowledgeDocumentId, knowledgeDocuments.id))
        .where(eq(knowledgeDocuments.companyId, companyId))
        .orderBy(desc(knowledgeDocuments.updatedAt));
      return rows.map((r) => summary(r.doc, r.state));
    },

    get: async (companyId: string, id: string) => {
      const [row] = await db
        .select({ doc: knowledgeDocuments, state: ragIngestState })
        .from(knowledgeDocuments)
        .leftJoin(ragIngestState, eq(ragIngestState.knowledgeDocumentId, knowledgeDocuments.id))
        .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, id)));
      if (!row) return null;
      return { ...summary(row.doc, row.state), body: row.doc.body, format: row.doc.format };
    },

    create: async (companyId: string, input: KnowledgeInput, userId: string | null): Promise<KnowledgeSummary> => {
      const hash = contentHash(input.title, input.body);
      const [doc] = await db
        .insert(knowledgeDocuments)
        .values({
          companyId,
          title: input.title ?? null,
          body: input.body,
          source: input.source ?? "manual",
          folderId: input.folderId ?? null,
          tags: input.tags ?? [],
          contentHash: hash,
          createdByUserId: userId,
          updatedByUserId: userId,
        })
        .returning();
      await db.insert(ragIngestState).values({ companyId, knowledgeDocumentId: doc.id, status: "pending" });
      void runIngest(companyId, { id: doc.id, title: doc.title, body: doc.body, source: doc.source, folderId: doc.folderId, tags: doc.tags ?? [], contentHash: hash });
      return summary(doc, null);
    },

    update: async (companyId: string, id: string, input: KnowledgeInput, userId: string | null): Promise<KnowledgeSummary | null> => {
      const hash = contentHash(input.title, input.body);
      const [doc] = await db
        .update(knowledgeDocuments)
        .set({
          title: input.title ?? null,
          body: input.body,
          source: input.source ?? "manual",
          folderId: input.folderId ?? null,
          tags: input.tags ?? [],
          contentHash: hash,
          updatedByUserId: userId,
          updatedAt: new Date(),
        })
        .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, id)))
        .returning();
      if (!doc) return null;
      await setState(doc.id, { status: "stale" });
      void runIngest(companyId, { id: doc.id, title: doc.title, body: doc.body, source: doc.source, folderId: doc.folderId, tags: doc.tags ?? [], contentHash: hash }, true);
      return summary(doc, null);
    },

    remove: async (companyId: string, id: string): Promise<boolean> => {
      const [doc] = await db
        .select({ id: knowledgeDocuments.id })
        .from(knowledgeDocuments)
        .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, id)));
      if (!doc) return false;
      await ragClient.deleteDocument(companyId, id).catch(() => undefined);
      await db.delete(knowledgeDocuments).where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, id)));
      return true;
    },

    reindex: async (companyId: string, id: string): Promise<boolean> => {
      const [doc] = await db
        .select()
        .from(knowledgeDocuments)
        .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, id)));
      if (!doc) return false;
      void runIngest(companyId, { id: doc.id, title: doc.title, body: doc.body, source: doc.source, folderId: doc.folderId, tags: doc.tags ?? [], contentHash: doc.contentHash }, true);
      return true;
    },

    search: async (companyId: string, query: string, topK?: number, filter?: Record<string, unknown>): Promise<SearchHit[]> => {
      const r = await ragClient.search(companyId, { query, topK, filter });
      return r.results;
    },
  };
}
