/**
 * Checks for per-user Kiro credential config: file parsing/validation, encrypted
 * storage + metadata derivation, and the Test (token refresh) path with a stubbed
 * fetch (success and failure). No network and no AGPL gateway code involved.
 *
 *   DATABASE_URL=... BETTER_AUTH_SECRET=... PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=... \
 *   tsx server/scripts/verify-kiro.ts
 */
import { eq } from "drizzle-orm";
import { createDb, authUsers, kiroUserConnections } from "@paperclipai/db";
import { kiroService } from "../src/services/kiro/service.js";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
  console.log("  ok -", msg);
}

const AUTH_FILE = JSON.stringify({
  refreshToken: "kiro-refresh-abc",
  accessToken: "kiro-access-xyz",
  profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/abc123",
  region: "us-east-1",
});
const SSO_FILE = JSON.stringify({
  clientId: "client-123",
  clientSecret: "secret-456",
  refreshToken: "sso-refresh-789",
  region: "us-east-1",
  startUrl: "https://my-org.awsapps.com/start",
});

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL required");
  const db = createDb(dbUrl);
  const svc = kiroService(db);

  const user = await db.select({ id: authUsers.id }).from(authUsers).limit(1).then((r) => r[0]);
  if (!user) throw new Error("No user in the database to attach a Kiro connection to");
  const userId = user.id;
  await db.delete(kiroUserConnections).where(eq(kiroUserConnections.userId, userId));

  const realFetch = globalThis.fetch;
  try {
    console.log("1) validation rejects bad files");
    let threw = false;
    try { await svc.saveConnection(userId, { authToken: "not json" }); } catch { threw = true; }
    assert(threw, "invalid JSON is rejected");
    threw = false;
    try { await svc.saveConnection(userId, { authToken: JSON.stringify({ accessToken: "x" }) }); } catch { threw = true; }
    assert(threw, "auth file without refreshToken is rejected");

    console.log("2) save + metadata derivation (encrypted at rest)");
    const saved = await svc.saveConnection(userId, { authToken: AUTH_FILE, ssoToken: SSO_FILE });
    assert(saved.hasAuthToken && saved.hasSsoToken, "both files stored");
    assert(saved.profileArn === "arn:aws:codewhisperer:us-east-1:123456789012:profile/abc123", "profileArn captured");
    assert(saved.region === "us-east-1", "region captured");
    assert(saved.accountLabel === "AWS account 123456789012", "account label derived from ARN");
    assert(saved.status === "unverified", "status starts unverified");
    const row = await db.select().from(kiroUserConnections).where(eq(kiroUserConnections.userId, userId)).then((r) => r[0]);
    assert(row && !row.authTokenEncrypted.includes("kiro-refresh-abc"), "token is not stored in plaintext");

    console.log("3) Test: successful refresh → verified");
    globalThis.fetch = (async () => new Response(JSON.stringify({ accessToken: "fresh-token" }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    const result = await svc.testConnection(userId);
    assert(result.ok && result.region === "us-east-1", "test reports success");
    assert((await svc.getConnection(userId))!.status === "verified", "status becomes verified");

    console.log("4) Test: rejected credentials → error status");
    globalThis.fetch = (async () => new Response(JSON.stringify({ message: "invalid_grant" }), { status: 400, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    let failed = false;
    try { await svc.testConnection(userId); } catch { failed = true; }
    assert(failed, "test throws on rejection");
    const afterErr = await svc.getConnection(userId);
    assert(afterErr!.status === "error" && Boolean(afterErr!.lastError), "status becomes error with a message");

    console.log("\nALL KIRO CHECKS PASSED");
  } finally {
    globalThis.fetch = realFetch;
    await db.delete(kiroUserConnections).where(eq(kiroUserConnections.userId, userId));
    console.log("cleaned up test data");
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error("\nVERIFY FAILED:", err?.message ?? err);
  process.exit(1);
});
