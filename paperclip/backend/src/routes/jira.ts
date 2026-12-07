import {type Request, type Response, Router} from "express";
import type {Db} from "@paperclipai/db";
import {jiraService} from "../services/jira/service.js";
import {JiraApiError} from "../services/jira/client.js";
import {assertCompanyAccess, assertInstanceAdmin} from "./authz.js";

function str(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Jira tracking (Phase 1): an admin stores a Jira API-token connection per
 * organization, lists Jira issues by JQL, and pulls selected issues in as
 * native board tasks for tracking. Status is synced one way (Jira → Paperclip).
 */
export function jiraRoutes(db: Db) {
    const router = Router();
    const svc = jiraService(db);

    // Turn Jira/client failures into a clean 400 instead of a 500.
    function handle(res: Response, run: () => Promise<void>): Promise<void> {
        return run().catch((err) => {
            if (err instanceof JiraApiError) {
                res.status(err.status === 401 || err.status === 403 ? 400 : 502).json({error: err.message});
                return;
            }
            throw err;
        });
    }

    router.get("/companies/:companyId/jira/connection", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const connection = await svc.getConnection(companyId);
        res.json({connected: Boolean(connection), connection});
    });

    router.put("/companies/:companyId/jira/connection", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertInstanceAdmin(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const baseUrl = str(body.baseUrl);
        const email = str(body.email);
        const token = str(body.token);
        if (!baseUrl || !email || !token) {
            res.status(400).json({error: "baseUrl, email and token are required."});
            return;
        }
        try {
            // eslint-disable-next-line no-new
            new URL(baseUrl);
        } catch {
            res.status(400).json({error: "baseUrl must be a valid URL (e.g. https://your-domain.atlassian.net)."});
            return;
        }
        const saved = await svc.saveConnection(
            companyId,
            {baseUrl, email, token, defaultJql: str(body.defaultJql)},
            req.actor.userId ?? null,
        );
        res.json({connected: true, connection: saved});
    });

    router.delete("/companies/:companyId/jira/connection", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertInstanceAdmin(req);
        await svc.deleteConnection(companyId);
        res.json({connected: false});
    });

    router.post("/companies/:companyId/jira/test", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertInstanceAdmin(req);
        await handle(res, async () => {
            const account = await svc.testConnection(companyId);
            res.json({ok: true, account});
        });
    });

    router.get("/companies/:companyId/jira/search", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const jql = str(req.query.jql) ?? "order by updated DESC";
        await handle(res, async () => {
            const issues = await svc.search(companyId, jql);
            res.json({issues});
        });
    });

    router.post("/companies/:companyId/jira/import", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const jiraKey = str(body.jiraKey);
        if (!jiraKey) {
            res.status(400).json({error: "jiraKey is required."});
            return;
        }
        await handle(res, async () => {
            const tracked = await svc.importIssue(companyId, {
                jiraKey,
                projectId: str(body.projectId),
                userId: req.actor.userId ?? null,
            });
            res.json({tracked});
        });
    });

    router.get("/companies/:companyId/jira/tracked", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const tracked = await svc.listTracked(companyId);
        res.json({tracked});
    });

    router.post("/companies/:companyId/jira/resync", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        await handle(res, async () => {
            const result = await svc.resync(companyId);
            res.json(result);
        });
    });

    // Push Paperclip status changes back to Jira (Paperclip → Jira).
    router.post("/companies/:companyId/jira/push", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        await handle(res, async () => {
            const result = await svc.pushAll(companyId);
            res.json(result);
        });
    });

    // Two-way sync: push Paperclip changes, then pull Jira status back.
    router.post("/companies/:companyId/jira/sync", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        await handle(res, async () => {
            const result = await svc.syncAll(companyId);
            res.json(result);
        });
    });

    return router;
}
