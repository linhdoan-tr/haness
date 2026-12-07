import {and, eq} from "drizzle-orm";
import type {Db} from "@paperclipai/db";
import {authUsers, instanceUserRoles} from "@paperclipai/db";
import {signUpCredentialUser} from "./auth/better-auth.js";

export type SeedAdminResult =
    | { status: "seeded"; email: string; userId: string }
    | { status: "exists"; userId: string | null }
    | { status: "disabled" };

/**
 * First-run admin seed for authenticated deployments.
 *
 * On a fresh instance (no `instance_admin` yet) this creates a single admin
 * account with a default credential and marks it `mustChangePassword`, so the
 * very first sign-in is forced through a password change before the account can
 * reach anything else. Fully idempotent: once any instance admin exists it does
 * nothing, so restarts never clobber a changed password or re-seed.
 *
 * Defaults (override via env):
 *   PAPERCLIP_SEED_ADMIN          "true" to enable (default), "false" to skip
 *   PAPERCLIP_SEED_ADMIN_EMAIL    default "admin@paperclip.local"
 *   PAPERCLIP_SEED_ADMIN_PASSWORD default "admin"
 *   PAPERCLIP_SEED_ADMIN_NAME     default "admin"
 */
export async function ensureSeedAdmin(
    db: Db,
    trustedOrigins: string[],
): Promise<SeedAdminResult> {
    if ((process.env.PAPERCLIP_SEED_ADMIN ?? "true").toLowerCase() === "false") {
        return {status: "disabled"};
    }

    const email = (process.env.PAPERCLIP_SEED_ADMIN_EMAIL ?? "admin@paperclip.local")
        .trim()
        .toLowerCase();
    const password = process.env.PAPERCLIP_SEED_ADMIN_PASSWORD ?? "admin";
    const name = process.env.PAPERCLIP_SEED_ADMIN_NAME ?? "admin";

    // Idempotency keys on the seed email, not on "any instance admin exists": a
    // local_trusted instance already carries a board principal with the
    // instance_admin role, and that must not stop the credential admin from being
    // created when the instance switches to authenticated mode. Once the seed
    // account exists we never touch it again (so a changed password survives).
    const existing = await db
        .select({id: authUsers.id})
        .from(authUsers)
        .where(eq(authUsers.email, email))
        .then((rows) => rows[0]?.id ?? null);
    if (existing) {
        return {status: "exists", userId: existing};
    }

    const {userId} = await signUpCredentialUser(db, trustedOrigins, {email, password, name});

    const existingRole = await db
        .select({userId: instanceUserRoles.userId})
        .from(instanceUserRoles)
        .where(and(eq(instanceUserRoles.userId, userId), eq(instanceUserRoles.role, "instance_admin")))
        .then((rows) => rows[0] ?? null);
    if (!existingRole) {
        await db.insert(instanceUserRoles).values({userId, role: "instance_admin"});
    }

    await db
        .update(authUsers)
        .set({mustChangePassword: true, updatedAt: new Date()})
        .where(eq(authUsers.id, userId));

    return {status: "seeded", email, userId};
}
