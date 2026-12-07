import {type Request, type Response, Router} from "express";
import {timingSafeEqual} from "node:crypto";
import type {Db} from "@paperclipai/db";
import {kiroService} from "../services/kiro/service.js";
import {verifyGatewayToken} from "../services/kiro/token.js";

function secretsMatch(provided: string, expected: string): boolean {
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Internal endpoint the (multi-tenant) Kiro gateway calls to exchange a per-user
 * gateway token for that user's Kiro credentials. Authenticated by a shared
 * callback secret, not a user session — the gateway is the only caller.
 *
 * Fail-closed: without PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET set, every request
 * is rejected (the feature is simply off).
 */
export function kiroGatewayRoutes(db: Db) {
    const router = Router();
    const svc = kiroService(db);

    router.post("/internal/kiro/resolve", async (req: Request, res: Response) => {
        const expected = process.env.PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET?.trim();
        const provided = typeof req.headers["x-paperclip-gateway-secret"] === "string"
            ? (req.headers["x-paperclip-gateway-secret"] as string)
            : "";
        if (!expected || !provided || !secretsMatch(provided, expected)) {
            res.status(401).json({error: "unauthorized"});
            return;
        }
        const token = typeof (req.body as { token?: unknown })?.token === "string"
            ? ((req.body as { token: string }).token).trim()
            : "";
        const claims = token ? verifyGatewayToken(token) : null;
        if (!claims) {
            res.status(401).json({error: "invalid or expired token"});
            return;
        }
        const credentials = await svc.resolveCredentials(claims.userId);
        if (!credentials) {
            res.status(404).json({error: "no Kiro connection for this user"});
            return;
        }
        res.json({userId: claims.userId, credentials});
    });

    return router;
}
