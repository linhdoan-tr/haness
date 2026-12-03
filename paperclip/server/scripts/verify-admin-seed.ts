/**
 * Standalone end-to-end check for the first-run admin login flow, run against a
 * throwaway database so it never touches a real instance. Exercises: seed →
 * sign in with the default credential → change password → confirm the
 * must-change-password flag clears automatically. Run with:
 *
 *   DATABASE_URL=postgres://.../paperclip_verify \
 *   BETTER_AUTH_SECRET=... \
 *   tsx server/scripts/verify-admin-seed.ts
 */
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { createDb, authUsers, authAccounts, instanceUserRoles } from "@paperclipai/db";
import { ensureSeedAdmin } from "../src/seed-admin.js";
import { createBetterAuthHandler, createBetterAuthInstance } from "../src/auth/better-auth.js";
import type { Config } from "../src/config.js";

const ORIGIN = "http://localhost:3199";
const EMAIL = "admin@paperclip.local";

function testConfig(): Config {
  return {
    deploymentMode: "authenticated",
    deploymentExposure: "private",
    authBaseUrlMode: "auto",
    authPublicBaseUrl: undefined,
    authDisableSignUp: true,
    allowedHostnames: ["localhost"],
    port: 3199,
  } as unknown as Config;
}

function sessionCookies(res: request.Response): string[] {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return cookies.filter((c) => c.includes("session_token"));
}

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + message);
  console.log("  ok -", message);
}

async function main() {
  process.env.PAPERCLIP_AUTH_RATE_LIMIT_ENABLED = "false";
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL required");
  const db = createDb(dbUrl);
  const trustedOrigins = [ORIGIN];

  console.log("1) seed admin");
  const seed = await ensureSeedAdmin(db as never, trustedOrigins);
  console.log("   seed result:", seed);
  assert(seed.status === "seeded", "first run seeds the admin");

  const user = await db.select().from(authUsers).where(eq(authUsers.email, EMAIL)).then((r) => r[0] ?? null);
  assert(user, "admin user row exists");
  assert(user!.mustChangePassword === true, "mustChangePassword is true after seed");
  const acct = await db.select().from(authAccounts).where(eq(authAccounts.userId, user!.id)).then((r) => r[0] ?? null);
  assert(acct?.providerId === "credential" && Boolean(acct?.password), "credential account has a hashed password");
  const role = await db.select().from(instanceUserRoles).where(eq(instanceUserRoles.userId, user!.id)).then((r) => r[0] ?? null);
  assert(role?.role === "instance_admin", "admin has instance_admin role");

  console.log("2) seed is idempotent");
  const seed2 = await ensureSeedAdmin(db as never, trustedOrigins);
  assert(seed2.status === "exists", "second run does not re-seed");

  console.log("3) sign in with admin / admin");
  const auth = createBetterAuthInstance(db as never, testConfig(), trustedOrigins);
  const app = express();
  app.all("/api/auth/{*authPath}", createBetterAuthHandler(auth));
  const signIn = await request(app)
    .post("/api/auth/sign-in/email")
    .set("origin", ORIGIN)
    .send({ email: EMAIL, password: "admin" });
  assert(signIn.status === 200, `sign-in returns 200 (got ${signIn.status})`);
  const cookies = sessionCookies(signIn);
  assert(cookies.length > 0, "sign-in sets a session cookie");

  console.log("4) change password clears the flag");
  const change = await request(app)
    .post("/api/auth/change-password")
    .set("origin", ORIGIN)
    .set("Cookie", cookies)
    .send({ currentPassword: "admin", newPassword: "new-strong-pass-123" });
  assert(change.status === 200, `change-password returns 200 (got ${change.status})`);
  const after = await db.select().from(authUsers).where(eq(authUsers.id, user!.id)).then((r) => r[0] ?? null);
  assert(after!.mustChangePassword === false, "mustChangePassword cleared after password change");

  console.log("5) new password works, old one does not");
  const signInNew = await request(app).post("/api/auth/sign-in/email").set("origin", ORIGIN).send({ email: EMAIL, password: "new-strong-pass-123" });
  assert(signInNew.status === 200, "sign-in with the new password succeeds");
  const signInOld = await request(app).post("/api/auth/sign-in/email").set("origin", ORIGIN).send({ email: EMAIL, password: "admin" });
  assert(signInOld.status !== 200, `sign-in with the old password fails (got ${signInOld.status})`);

  console.log("\nALL CHECKS PASSED");
}

main().then(() => process.exit(0)).catch((err) => {
  console.error("\nVERIFY FAILED:", err?.message ?? err);
  process.exit(1);
});
