import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Symmetric sealing for the GitLab access token so it is never stored in
 * plaintext. The 256-bit key is derived from an instance signing secret;
 * rotating that secret invalidates stored tokens (they must be re-entered),
 * which is the correct failure mode. Mirrors the Jira token sealing.
 */
function sealingKey(): Buffer {
  const secret =
    process.env.PAPERCLIP_TOOL_ACTION_SIGNING_SECRET ?? process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "PAPERCLIP_TOOL_ACTION_SIGNING_SECRET (or BETTER_AUTH_SECRET) must be set to store GitLab credentials.",
    );
  }
  return createHash("sha256").update(`gitlab-token-v1:${secret}`).digest();
}

/** AES-256-GCM seal → base64(iv | authTag | ciphertext). */
export function sealToken(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function openToken(sealed: string): string {
  const raw = Buffer.from(sealed, "base64");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", sealingKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}
