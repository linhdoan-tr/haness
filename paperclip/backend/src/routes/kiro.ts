import {type Request, type Response, Router} from "express";
import type {Db} from "@paperclipai/db";
import {kiroService} from "../services/kiro/service.js";
import {KiroApiError} from "../services/kiro/client.js";
import {KiroCredentialError} from "../services/kiro/parse.js";
import {assertAuthenticated} from "./authz.js";
import {forbidden} from "../errors.js";

function str(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Resolve the acting user's id; Kiro connections are strictly per-user. */
function requireUserId(req: Request): string {
    assertAuthenticated(req);
    const userId = req.actor.type !== "agent" ? req.actor.userId : null;
    if (!userId) {
        throw forbidden("A signed-in user is required to manage Kiro credentials.");
    }
    return userId;
}

/**
 * Per-user Kiro credentials. Each signed-in user uploads their own Kiro IDE
 * auth token file and AWS SSO cache file; the gateway stores them encrypted and
 * can verify them against Kiro. Credentials are scoped to the acting user — a
 * user only ever reads or writes their own.
 */
export function kiroRoutes(db: Db) {
    const router = Router();
    const svc = kiroService(db);

    function handle(res: Response, run: () => Promise<void>): Promise<void> {
        return run().catch((err) => {
            if (err instanceof KiroCredentialError) {
                res.status(400).json({error: err.message});
                return;
            }
            if (err instanceof KiroApiError) {
                res.status(err.status === 401 || err.status === 403 || err.status === 400 ? 400 : 502).json({error: err.message});
                return;
            }
            throw err;
        });
    }

    router.get("/me/kiro/connection", async (req: Request, res: Response) => {
        const userId = requireUserId(req);
        const connection = await svc.getConnection(userId);
        res.json({connected: Boolean(connection), connection});
    });

    router.put("/me/kiro/connection", async (req: Request, res: Response) => {
        const userId = requireUserId(req);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const authToken = str(body.authToken);
        if (!authToken) {
            res.status(400).json({error: "The Kiro auth token file (authToken) is required."});
            return;
        }
        await handle(res, async () => {
            const connection = await svc.saveConnection(userId, {authToken, ssoToken: str(body.ssoToken)});
            res.json({connected: true, connection});
        });
    });

    router.delete("/me/kiro/connection", async (req: Request, res: Response) => {
        const userId = requireUserId(req);
        await svc.deleteConnection(userId);
        res.json({connected: false});
    });

    router.post("/me/kiro/test", async (req: Request, res: Response) => {
        const userId = requireUserId(req);
        await handle(res, async () => {
            const result = await svc.testConnection(userId);
            res.json(result);
        });
    });

    return router;
}
