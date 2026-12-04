import { createHmac } from "node:crypto";

/**
 * Per-company token for the rag-service. Must match rag-service's verifier
 * (rag-service/src/token.ts): base64url(JSON {companyId, exp}) + "." +
 * base64url(HMAC-SHA256(payloadB64, RAG_SERVICE_SECRET)) — signed with the RAW
 * shared secret (no namespace derivation), the same value configured on both
 * sides as RAG_SERVICE_SECRET.
 */

function secret(): string {
  const value = process.env.RAG_SERVICE_SECRET;
  if (!value) throw new Error("RAG_SERVICE_SECRET must be set to call the rag-service.");
  return value;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const DEFAULT_TTL_SECONDS = 60 * 60;

export function mintRagToken(companyId: string, ttlSeconds = DEFAULT_TTL_SECONDS): string {
  const payload = { companyId, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const payloadB64 = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const sig = b64url(createHmac("sha256", secret()).update(payloadB64).digest());
  return `${payloadB64}.${sig}`;
}
