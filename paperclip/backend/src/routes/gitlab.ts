import {type Request, type Response, Router} from "express";
import type {Db} from "@paperclipai/db";
import {gitlabService, type RepoLinkInput} from "../services/gitlab/service.js";
import {GitlabApiError} from "../services/gitlab/client.js";
import {assertCompanyAccess, assertInstanceAdmin} from "./authz.js";

function str(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parseRepoLinks(value: unknown): RepoLinkInput[] {
    if (!Array.isArray(value)) return [];
    const out: RepoLinkInput[] = [];
    for (const entry of value) {
        const repo = (entry ?? {}) as Record<string, unknown>;
        const gitlabProjectId = str(repo.gitlabProjectId) ?? str(repo.id);
        const pathWithNamespace = str(repo.pathWithNamespace);
        const name = str(repo.name) ?? pathWithNamespace;
        if (!gitlabProjectId || !name || !pathWithNamespace) continue;
        out.push({gitlabProjectId, name, pathWithNamespace, webUrl: str(repo.webUrl)});
    }
    return out;
}

/**
 * GitLab integration: an instance admin stores a GitLab access-token connection
 * per organization; any company member can then list the token's repositories
 * and attach several of them to a project (used when creating/editing a project).
 */
export function gitlabRoutes(db: Db) {
    const router = Router();
    const svc = gitlabService(db);

    // Turn GitLab/client failures into a clean 400/502 instead of a 500.
    function handle(res: Response, run: () => Promise<void>): Promise<void> {
        return run().catch((err) => {
            if (err instanceof GitlabApiError) {
                res.status(err.status === 401 || err.status === 403 ? 400 : 502).json({error: err.message});
                return;
            }
            throw err;
        });
    }

    router.get("/companies/:companyId/gitlab/connection", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const connection = await svc.getConnection(companyId);
        res.json({connected: Boolean(connection), connection});
    });

    router.put("/companies/:companyId/gitlab/connection", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertInstanceAdmin(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const baseUrl = str(body.baseUrl) ?? "https://gitlab.com";
        const token = str(body.token);
        if (!token) {
            res.status(400).json({error: "token is required."});
            return;
        }
        try {
            // eslint-disable-next-line no-new
            new URL(baseUrl);
        } catch {
            res.status(400).json({error: "baseUrl must be a valid URL (e.g. https://gitlab.com)."});
            return;
        }
        await handle(res, async () => {
            const saved = await svc.saveConnection(companyId, {baseUrl, token}, req.actor.userId ?? null);
            res.json({connected: true, connection: saved});
        });
    });

    router.delete("/companies/:companyId/gitlab/connection", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertInstanceAdmin(req);
        await svc.deleteConnection(companyId);
        res.json({connected: false});
    });

    router.post("/companies/:companyId/gitlab/test", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertInstanceAdmin(req);
        await handle(res, async () => {
            const account = await svc.testConnection(companyId);
            res.json({ok: true, account});
        });
    });

    router.get("/companies/:companyId/gitlab/repositories", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        await handle(res, async () => {
            const repositories = await svc.listAvailableRepos(companyId, str(req.query.search));
            res.json({repositories});
        });
    });

    router.get("/companies/:companyId/gitlab/projects/:projectId/repositories", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const repos = await svc.listProjectRepos(companyId, req.params.projectId as string);
        res.json({repos});
    });

    router.put("/companies/:companyId/gitlab/projects/:projectId/repositories", async (req: Request, res: Response) => {
        const companyId = req.params.companyId as string;
        assertCompanyAccess(req, companyId);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const repos = parseRepoLinks(body.repos);
        const saved = await svc.setProjectRepos(companyId, req.params.projectId as string, repos);
        res.json({repos: saved});
    });

    return router;
}
