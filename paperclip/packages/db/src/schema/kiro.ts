import { pgTable, uuid, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { authUsers } from "./auth.js";

/**
 * Per-user Kiro (Amazon CodeWhisperer / Q Developer) connection. Each user
 * uploads two credential files to connect their own Kiro profile:
 *   1. Kiro IDE auth token file   (refreshToken, accessToken, profileArn)
 *   2. AWS SSO OIDC cache file     (clientId, clientSecret, refreshToken)
 * Both file contents are stored encrypted (AES-256-GCM); the same sealing used
 * for Jira/GitLab tokens — see server/src/services/kiro/crypto.ts.
 *
 * One row per user: a user's Kiro profile is their own, independent of company,
 * so agents run with the requesting user's profile and many users' profiles can
 * be active at once.
 */
export const kiroUserConnections = pgTable(
  "kiro_user_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    // AES-256-GCM sealed JSON contents of the uploaded files.
    authTokenEncrypted: text("auth_token_encrypted").notNull(),
    ssoTokenEncrypted: text("sso_token_encrypted"),
    // Derived, non-secret metadata captured from the files for display/routing.
    profileArn: text("profile_arn"),
    region: text("region"),
    accountLabel: text("account_label"),
    // "unverified" | "verified" | "error"
    status: text("status").notNull().default("unverified"),
    lastError: text("last_error"),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userUq: uniqueIndex("kiro_user_connections_user_uq").on(table.userId),
  }),
);
