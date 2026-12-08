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

    /**
     * Rename a knowledge space (tag) across every document that carries it.
     * Renaming onto an existing space name merges the two (tags are de-duped).
     * Affected documents are re-ingested (force) so the rag-service's tag
     * metadata stays in sync for filtered retrieval. Returns the document count.
     */
    renameSpace: async (companyId: string, from: string, to: string): Promise<{ updated: number }> => {
      const f = from.trim();
      const t = to.trim();
      if (!f || !t || f === t) return { updated: 0 };
      const rows = await db
        .select()
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.companyId, companyId));
      let updated = 0;
      for (const doc of rows) {
        const tags = doc.tags ?? [];
        if (!tags.includes(f)) continue;
        const next = [...new Set(tags.map((x) => (x === f ? t : x)))];
        await db
          .update(knowledgeDocuments)
          .set({ tags: next, updatedAt: new Date() })
          .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, doc.id)));
        updated += 1;
        void runIngest(companyId, { id: doc.id, title: doc.title, body: doc.body, source: doc.source, folderId: doc.folderId, tags: next, contentHash: doc.contentHash }, true);
      }
      return { updated };
    },

    /**
     * Create a knowledge space (tag) by adding it to the given documents. A space
     * only exists through the documents that carry it, so at least one document is
     * required. Affected documents are re-ingested so retrieval can filter on the
     * new space. Returns the number of documents newly tagged.
     */
    addSpace: async (companyId: string, name: string, documentIds: string[]): Promise<{ updated: number }> => {
      const n = name.trim();
      const ids = [...new Set((documentIds ?? []).filter((x) => typeof x === "string" && x.length > 0))];
      if (!n || ids.length === 0) return { updated: 0 };
      let updated = 0;
      for (const id of ids) {
        const [doc] = await db
          .select()
          .from(knowledgeDocuments)
          .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, id)));
        if (!doc) continue;
        const tags = doc.tags ?? [];
        if (tags.includes(n)) continue;
        const next = [...tags, n];
        await db
          .update(knowledgeDocuments)
          .set({ tags: next, updatedAt: new Date() })
          .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, doc.id)));
        updated += 1;
        void runIngest(companyId, { id: doc.id, title: doc.title, body: doc.body, source: doc.source, folderId: doc.folderId, tags: next, contentHash: doc.contentHash }, true);
      }
      return { updated };
    },

    /**
     * Remove a knowledge space (tag) from every document that carries it, then
     * re-ingest those documents so retrieval filters drop the tag. The documents
     * themselves are kept. Returns the document count affected.
     */
    deleteSpace: async (companyId: string, name: string): Promise<{ updated: number }> => {
      const n = name.trim();
      if (!n) return { updated: 0 };
      const rows = await db
        .select()
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.companyId, companyId));
      let updated = 0;
      for (const doc of rows) {
        const tags = doc.tags ?? [];
        if (!tags.includes(n)) continue;
        const next = tags.filter((x) => x !== n);
        await db
          .update(knowledgeDocuments)
          .set({ tags: next, updatedAt: new Date() })
          .where(and(eq(knowledgeDocuments.companyId, companyId), eq(knowledgeDocuments.id, doc.id)));
        updated += 1;
        void runIngest(companyId, { id: doc.id, title: doc.title, body: doc.body, source: doc.source, folderId: doc.folderId, tags: next, contentHash: doc.contentHash }, true);
      }
      return { updated };
    },

    search: async (companyId: string, query: string, topK?: number, filter?: Record<string, unknown>, timeoutMs?: number): Promise<SearchHit[]> => {
      const r = await ragClient.search(companyId, { query, topK, filter }, timeoutMs);
      return r.results;
    },
  };
}
