import { Router, type Request, type Response } from "express";
import type { Db } from "@paperclipai/db";
import { knowledgeService, type KnowledgeInput } from "../services/rag/service.js";
import { RagServiceError } from "../services/rag/client.js";
import { assertCompanyAccess } from "./authz.js";

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parseTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
}

function parseInput(body: Record<string, unknown>): KnowledgeInput | null {
  const bodyText = str(body.body);
  if (!bodyText) return null;
  return {
    title: str(body.title),
    body: bodyText,
    source: str(body.source) ?? undefined,
    folderId: str(body.folderId),
    tags: parseTags(body.tags),
  };
}

/**
 * Knowledge "Second Brain": company-scoped document library + semantic search.
 * Ingest/search are delegated to the standalone rag-service; this layer owns the
 * documents, ingest state and company-access enforcement.
 */
export function ragRoutes(db: Db) {
  const router = Router();
  const svc = knowledgeService(db);

  function handle(res: Response, run: () => Promise<void>): Promise<void> {
    return run().catch((err) => {
      if (err instanceof RagServiceError) {
        res.status(err.status === 400 ? 400 : 502).json({ error: err.message });
        return;
      }
      throw err;
    });
  }

  router.get("/companies/:companyId/knowledge", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    res.json({ documents: await svc.list(companyId) });
  });

  router.post("/companies/:companyId/knowledge", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const input = parseInput((req.body ?? {}) as Record<string, unknown>);
    if (!input) {
      res.status(400).json({ error: "body is required." });
      return;
    }
    const doc = await svc.create(companyId, input, req.actor.userId ?? null);
    res.status(201).json({ document: doc });
  });

  router.get("/companies/:companyId/knowledge/:id", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const doc = await svc.get(companyId, req.params.id as string);
    if (!doc) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json({ document: doc });
  });

  router.put("/companies/:companyId/knowledge/:id", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const input = parseInput((req.body ?? {}) as Record<string, unknown>);
    if (!input) {
      res.status(400).json({ error: "body is required." });
      return;
    }
    const doc = await svc.update(companyId, req.params.id as string, input, req.actor.userId ?? null);
    if (!doc) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json({ document: doc });
  });

  router.delete("/companies/:companyId/knowledge/:id", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const ok = await svc.remove(companyId, req.params.id as string);
    res.status(ok ? 200 : 404).json({ deleted: ok });
  });

  router.post("/companies/:companyId/knowledge/:id/reindex", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const ok = await svc.reindex(companyId, req.params.id as string);
    res.status(ok ? 202 : 404).json({ reindexing: ok });
  });

  router.post("/companies/:companyId/knowledge/search", async (req: Request, res: Response) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const query = str(body.query);
    if (!query) {
      res.status(400).json({ error: "query is required." });
      return;
    }
    const topK = typeof body.topK === "number" ? body.topK : undefined;
    const filter = body.filter && typeof body.filter === "object" ? (body.filter as Record<string, unknown>) : undefined;
    await handle(res, async () => {
      const results = await svc.search(companyId, query, topK, filter);
      res.json({ query, count: results.length, results });
    });
  });

  return router;
}
