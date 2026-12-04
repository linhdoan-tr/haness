/**
 * Middleware xác thực: đọc token per-company từ `Authorization: Bearer <t>`
 * (hoặc header `x-api-key`), verify HMAC, gắn companyId vào request.
 * Fail-closed: thiếu/sai/hết hạn token → 401, không lộ chi tiết.
 */
import type { Request, Response, NextFunction } from "express";
import { config } from "./config.js";
import { verifyToken } from "./token.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      companyId?: string;
    }
  }
}

function extractToken(req: Request): string | null {
  const auth = req.header("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const apiKey = req.header("x-api-key");
  if (apiKey) return apiKey.trim();
  return null;
}

export function requireCompany(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: "missing token" });
    return;
  }
  const result = verifyToken(token, config.secret);
  if (!result.ok) {
    res.status(401).json({ error: "invalid token" });
    return;
  }
  req.companyId = result.payload.companyId;
  next();
}
