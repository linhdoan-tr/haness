import {type Request, type Response, Router} from "express";
import type {Db} from "@paperclipai/db";
import {type KnowledgeInput, knowledgeService} from "../services/rag/service.js";
import {RagServiceError} from "../services/rag/client.js";
import {assertBoardOrAgent, assertCompanyAccess, getActorInfo} from "./authz.js";
import {logActivity} from "../services/activity-log.js";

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

    async function audit(req: Request, companyId: string, id: string, action: string) {
        const actor = getActorInfo(req);
        await logActivity(db, {
            companyId,
            actorType: actor.actorType,
            actorId: actor.actorId,
            agentId: actor.agentId,
            runId: actor.runId,
            agentApiKeyId: actor.agentApiKeyId,
            action: `knowledge.${action}`,
            entityType: "knowledge_document",
            entityId: id,
        });
    }

    function handle(res: Response, run: () => Promise<void>): Promise<void> {
        return run().catch((err) => {
            if (err instanceof RagServiceError) {
                res.status(err.status === 400 ? 400 : 502).json({error: err.message});
                return;
            }
            throw err;
        });
    }

    router.get("/companies/:companyId/knowledge", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        res.json({documents: await svc.list(companyId)});
    });

    router.post("/companies/:companyId/knowledge", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const input = parseInput((req.body ?? {}) as Record<string, unknown>);
        if (!input) {
            res.status(400).json({error: "body is required."});
            return;
        }
        const doc = await svc.create(companyId, input, req.actor.userId ?? null);
        await audit(req, companyId, doc.id, "created");
        res.status(201).json({document: doc});
    });

    router.get("/companies/:companyId/knowledge/:id", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const doc = await svc.get(companyId, req.params.id as string);
        if (!doc) {
            res.status(404).json({error: "not found"});
            return;
        }
        res.json({document: doc});
    });

    router.put("/companies/:companyId/knowledge/:id", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const input = parseInput((req.body ?? {}) as Record<string, unknown>);
        if (!input) {
            res.status(400).json({error: "body is required."});
            return;
        }
        const doc = await svc.update(companyId, req.params.id as string, input, req.actor.userId ?? null);
        if (!doc) {
            res.status(404).json({error: "not found"});
            return;
        }
        await audit(req, companyId, doc.id, "updated");
        res.json({document: doc});
    });

    router.delete("/companies/:companyId/knowledge/:id", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const ok = await svc.remove(companyId, req.params.id as string);
        if (ok) await audit(req, companyId, req.params.id as string, "deleted");
        res.status(ok ? 200 : 404).json({deleted: ok});
    });

    router.post("/companies/:companyId/knowledge/:id/reindex", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const ok = await svc.reindex(companyId, req.params.id as string);
        if (ok) await audit(req, companyId, req.params.id as string, "reindex_requested");
        res.status(ok ? 202 : 404).json({reindexing: ok});
    });

    router.post("/companies/:companyId/knowledge/search", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const query = str(body.query);
        if (!query) {
            res.status(400).json({error: "query is required."});
            return;
        }
        const topK = typeof body.topK === "number" ? body.topK : undefined;
        if (body.topK !== undefined && (!Number.isInteger(topK) || topK! < 1 || topK! > 20)) {
            res.status(400).json({error: "topK must be an integer between 1 and 20."});
            return;
        }
        const filter = body.filter && typeof body.filter === "object" ? (body.filter as Record<string, unknown>) : undefined;
        await handle(res, async () => {
            const results = await svc.search(companyId, query, topK, filter);
            res.json({query, count: results.length, results});
        });
    });

    router.post("/companies/:companyId/knowledge/spaces/add", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const name = str(body.name);
        const documentIds = Array.isArray(body.documentIds)
            ? body.documentIds.filter((v): v is string => typeof v === "string" && v.length > 0)
            : [];
        if (!name) {
            res.status(400).json({error: "name is required."});
            return;
        }
        if (documentIds.length === 0) {
            res.status(400).json({error: "documentIds is required."});
            return;
        }
        await handle(res, async () => {
            const result = await svc.addSpace(companyId, name, documentIds);
            await audit(req, companyId, name, "space_created");
            res.json(result);
        });
    });

    router.post("/companies/:companyId/knowledge/spaces/rename", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const from = str(body.from);
        const to = str(body.to);
        if (!from || !to) {
            res.status(400).json({error: "from and to are required."});
            return;
        }
        await handle(res, async () => {
            const result = await svc.renameSpace(companyId, from, to);
            await audit(req, companyId, to, "space_renamed");
            res.json(result);
        });
    });

    router.post("/companies/:companyId/knowledge/spaces/delete", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        assertBoardOrAgent(req);
        const name = str((req.body ?? {} as Record<string, unknown>).name);
        if (!name) {
            res.status(400).json({error: "name is required."});
            return;
        }
        await handle(res, async () => {
            const result = await svc.deleteSpace(companyId, name);
            await audit(req, companyId, name, "space_deleted");
            res.json(result);
        });
    });

    return router;
}
