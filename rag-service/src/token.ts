/**
 * Token per-company (HMAC) mà paperclip mint và rag-service xác thực.
 *
 * Định dạng (giống cơ chế token của kiro-gateway trong paperclip):
 *   base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload, secret))
 * payload = { companyId: string, exp: number (epoch giây) }
 *
 * Paperclip (Pha 5) sẽ mint theo đúng định dạng này với cùng RAG_SERVICE_SECRET.
 * rag-service chỉ cần verify; không tự mint trong luồng chính (có mint để test).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface TokenPayload {
  companyId: string;
  exp: number;
}

function b64urlEncode(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Buffer {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function sign(payloadB64: string, secret: string): string {
  return b64urlEncode(createHmac("sha256", secret).update(payloadB64).digest());
}

export function mintToken(companyId: string, secret: string, ttlSeconds = 3600): string {
  const payload: TokenPayload = { companyId, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const payloadB64 = b64urlEncode(Buffer.from(JSON.stringify(payload), "utf8"));
  return `${payloadB64}.${sign(payloadB64, secret)}`;
}

export type VerifyResult =
  | { ok: true; payload: TokenPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "expired" };

export function verifyToken(token: string, secret: string): VerifyResult {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return { ok: false, reason: "malformed" };
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);

  const expected = sign(payloadB64, secret);
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad_signature" };

  let payload: TokenPayload;
  try {
    payload = JSON.parse(b64urlDecode(payloadB64).toString("utf8")) as TokenPayload;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof payload.companyId !== "string" || !payload.companyId || typeof payload.exp !== "number") {
    return { ok: false, reason: "malformed" };
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) return { ok: false, reason: "expired" };
  return { ok: true, payload };
}
