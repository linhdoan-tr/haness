import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Per-user gateway tokens. The Kiro gateway is multi-tenant: dsh calls it with a
 * token that identifies the acting user, and the gateway exchanges that token
 * (via paperclip's /internal/kiro/resolve endpoint) for that user's Kiro
 * credentials. The token is a signed, short-lived HMAC bearer — it carries no
 * secret itself, only the user id and an expiry.
 *
 * Format: base64url(payloadJson) + "." + base64url(hmacSha256).
 */

function secret(): Buffer {
  const value =
    process.env.PAPERCLIP_KIRO_GATEWAY_SECRET ??
    process.env.PAPERCLIP_TOOL_ACTION_SIGNING_SECRET ??
    process.env.BETTER_AUTH_SECRET;
  if (!value) {
    throw new Error(
      "PAPERCLIP_KIRO_GATEWAY_SECRET (or a signing secret) must be set to mint Kiro gateway tokens.",
    );
  }
  return createHmac("sha256", value).update("kiro-gateway-token-v1").digest();
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function sign(payloadB64: string): string {
  return b64url(createHmac("sha256", secret()).update(payloadB64).digest());
}

export interface GatewayTokenClaims {
  userId: string;
  /** unix seconds */
  exp: number;
}

const DEFAULT_TTL_SECONDS = 60 * 60; // 1h — long enough for a run, short enough to bound exposure.

/** Mint a per-user gateway token valid for `ttlSeconds`. */
export function mintGatewayToken(userId: string, ttlSeconds = DEFAULT_TTL_SECONDS): string {
  const claims: GatewayTokenClaims = { userId, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const payloadB64 = b64url(Buffer.from(JSON.stringify(claims), "utf8"));
  return `${payloadB64}.${sign(payloadB64)}`;
}

/** Verify a gateway token; returns its claims or null when invalid/expired. */
export function verifyGatewayToken(token: string): GatewayTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts as [string, string];
  const expected = sign(payloadB64);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let claims: GatewayTokenClaims;
  try {
    claims = JSON.parse(fromB64url(payloadB64).toString("utf8")) as GatewayTokenClaims;
  } catch {
    return null;
  }
  if (!claims || typeof claims.userId !== "string" || !claims.userId.trim() || !Number.isFinite(claims.exp)) return null;
  if (claims.exp <= Math.floor(Date.now() / 1000)) return null;
  return claims;
}
