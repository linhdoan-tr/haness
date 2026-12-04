/**
 * HTTP server của rag-service (Pha 2 — khung).
 *
 *   GET /healthz            (không auth)  — kiểm tra Qdrant + Infinity
 *   GET /v1/collections     (auth)        — trạng thái collection + số điểm của company
 *
 * Ingest (/v1/ingest) và search (/v1/search) sẽ thêm ở Pha 3–4.
 */
import express from "express";
import { z } from "zod";
import { config } from "./config.js";
import { requireCompany } from "./auth.js";
import { collectionStatus, countForCompany } from "./qdrant.js";
import { infinityHealthy } from "./infinity.js";
import { ingestDocument, deleteDocument } from "./ingest.js";
import { searchKnowledge } from "./search.js";

const ingestSchema = z.object({
  documentId: z.string().min(1),
  revisionId: z.string().min(1),
  title: z.string().optional(),
  body: z.string(),
  format: z.string().optional(),
  folderId: z.string().optional(),
  source: z.string().optional(),
  tags: z.array(z.string()).optional(),
  force: z.boolean().optional(),
});

const deleteSchema = z.object({
  documentId: z.string().min(1),
});

const searchSchema = z.object({
  query: z.string().min(1),
  topK: z.number().int().positive().max(50).optional(),
  candidateK: z.number().int().positive().max(100).optional(),
  filter: z
    .object({
      folderId: z.string().optional(),
      source: z.string().optional(),
      documentIds: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
    })
    .optional(),
});

async function qdrantHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${config.qdrant.url}/healthz`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

export function createServer(): express.Express {
  const app = express();
  app.use(express.json({ limit: "8mb" }));

  app.get("/healthz", async (_req, res) => {
    const [qd, inf] = await Promise.all([qdrantHealthy(), infinityHealthy()]);
    const ok = qd && inf;
    res.status(ok ? 200 : 503).json({ ok, qdrant: qd, infinity: inf });
  });

  app.get("/v1/collections", requireCompany, async (req, res) => {
    try {
      const status = await collectionStatus();
      const pointsForCompany = await countForCompany(req.companyId!);
      res.json({
        collection: status.name,
        dim: status.dim,
        pointsTotal: status.pointsTotal,
        pointsForCompany,
        companyId: req.companyId,
        models: { embed: config.infinity.embedModel, rerank: config.infinity.rerankModel },
      });
    } catch (err) {
      res.status(502).json({ error: "qdrant query failed", detail: String(err).slice(0, 300) });
    }
  });

  app.post("/v1/ingest", requireCompany, async (req, res) => {
    const parsed = ingestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid body", detail: parsed.error.issues });
      return;
    }
    try {
      const result = await ingestDocument(req.companyId!, parsed.data);
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: "ingest failed", detail: String(err).slice(0, 400) });
    }
  });

  app.post("/v1/ingest/delete", requireCompany, async (req, res) => {
    const parsed = deleteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid body", detail: parsed.error.issues });
      return;
    }
    try {
      await deleteDocument(req.companyId!, parsed.data.documentId);
      res.json({ deleted: true, documentId: parsed.data.documentId });
    } catch (err) {
      res.status(502).json({ error: "delete failed", detail: String(err).slice(0, 400) });
    }
  });

  app.post("/v1/search", requireCompany, async (req, res) => {
    const parsed = searchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid body", detail: parsed.error.issues });
      return;
    }
    try {
      const results = await searchKnowledge(req.companyId!, parsed.data);
      res.json({ query: parsed.data.query, count: results.length, results });
    } catch (err) {
      res.status(502).json({ error: "search failed", detail: String(err).slice(0, 400) });
    }
  });

  // 404 mặc định.
  app.use((_req, res) => {
    res.status(404).json({ error: "not found" });
  });

  return app;
}
