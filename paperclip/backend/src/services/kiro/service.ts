import { eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { kiroUserConnections } from "@paperclipai/db";
import { openSecret, sealSecret } from "./crypto.js";
import { deriveMetadata, parseAuthToken, parseSsoToken, type KiroSsoToken } from "./parse.js";
import { verifyKiroCredentials } from "./client.js";

export interface KiroConnectionView {
  hasAuthToken: boolean;
  hasSsoToken: boolean;
  profileArn: string | null;
  region: string | null;
  accountLabel: string | null;
  status: string;
  lastError: string | null;
  lastVerifiedAt: Date | null;
  updatedAt: Date;
}

/** Raw Kiro credential fields the gateway needs to build a KiroAuthManager. */
export interface KiroResolvedCredentials {
  refreshToken: string;
  accessToken: string | null;
  profileArn: string | null;
  region: string | null;
  clientId: string | null;
  clientSecret: string | null;
  ssoRefreshToken: string | null;
}

export interface SaveKiroInput {
  /** Raw JSON text of the Kiro IDE auth token file. */
  authToken: string;
  /** Raw JSON text of the AWS SSO cache file (optional). */
  ssoToken?: string | null;
}

export function kiroService(db: Db) {
  async function loadRow(userId: string) {
    return db
      .select()
      .from(kiroUserConnections)
      .where(eq(kiroUserConnections.userId, userId))
      .then((rows) => rows[0] ?? null);
  }

  return {
    async getConnection(userId: string): Promise<KiroConnectionView | null> {
      const row = await loadRow(userId);
      if (!row) return null;
      return {
        hasAuthToken: Boolean(row.authTokenEncrypted),
        hasSsoToken: Boolean(row.ssoTokenEncrypted),
        profileArn: row.profileArn ?? null,
        region: row.region ?? null,
        accountLabel: row.accountLabel ?? null,
        status: row.status,
        lastError: row.lastError ?? null,
        lastVerifiedAt: row.lastVerifiedAt ?? null,
        updatedAt: row.updatedAt,
      };
    },

    /**
     * Store (or replace) a user's uploaded Kiro credential files. Both files
     * are validated and sealed; non-secret metadata is derived for display.
     * Saving resets verification status to "unverified" — call testConnection
     * to verify against Kiro.
     */
    async saveConnection(userId: string, input: SaveKiroInput): Promise<KiroConnectionView> {
      const auth = parseAuthToken(input.authToken);
      const sso: KiroSsoToken | null = input.ssoToken ? parseSsoToken(input.ssoToken) : null;
      const meta = deriveMetadata(auth, sso);
      const now = new Date();
      const values = {
        userId,
        authTokenEncrypted: sealSecret(input.authToken),
        ssoTokenEncrypted: input.ssoToken ? sealSecret(input.ssoToken) : null,
        profileArn: meta.profileArn,
        region: meta.region,
        accountLabel: meta.accountLabel,
        status: "unverified",
        lastVerifiedAt: null,
        lastError: null,
        updatedAt: now,
      };
      await db
        .insert(kiroUserConnections)
        .values(values)
        .onConflictDoUpdate({ target: kiroUserConnections.userId, set: values });
      return (await this.getConnection(userId))!;
    },

    async deleteConnection(userId: string): Promise<void> {
      await db.delete(kiroUserConnections).where(eq(kiroUserConnections.userId, userId));
    },

    /**
     * Resolve a user's stored Kiro credentials into the raw fields the gateway
     * needs to build a KiroAuthManager. Decrypts the uploaded files on demand;
     * creds never leave paperclip except through the gateway-authed endpoint.
     */
    async resolveCredentials(userId: string): Promise<KiroResolvedCredentials | null> {
      const row = await loadRow(userId);
      if (!row) return null;
      const auth = parseAuthToken(openSecret(row.authTokenEncrypted));
      const sso = row.ssoTokenEncrypted ? parseSsoToken(openSecret(row.ssoTokenEncrypted)) : null;
      return {
        refreshToken: auth.refreshToken,
        accessToken: auth.accessToken ?? null,
        profileArn: auth.profileArn ?? row.profileArn ?? null,
        region: auth.region ?? sso?.region ?? row.region ?? null,
        clientId: sso?.clientId ?? auth.clientId ?? null,
        clientSecret: sso?.clientSecret ?? auth.clientSecret ?? null,
        ssoRefreshToken: sso?.refreshToken ?? null,
      };
    },

    /**
     * Verify the stored credentials by performing a real Kiro token refresh.
     * Persists the outcome on the row (status + lastError + lastVerifiedAt).
     */
    async testConnection(userId: string): Promise<{ ok: boolean; region: string; accountLabel: string | null }> {
      const row = await loadRow(userId);
      if (!row) throw new Error("No Kiro connection is configured for this user.");
      const auth = parseAuthToken(openSecret(row.authTokenEncrypted));
      const sso = row.ssoTokenEncrypted ? parseSsoToken(openSecret(row.ssoTokenEncrypted)) : null;
      try {
        const region = await verifyKiroCredentials(auth, sso);
        await db
          .update(kiroUserConnections)
          .set({ status: "verified", lastError: null, lastVerifiedAt: new Date() })
          .where(eq(kiroUserConnections.userId, userId));
        return { ok: true, region, accountLabel: row.accountLabel ?? null };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await db
          .update(kiroUserConnections)
          .set({ status: "error", lastError: message })
          .where(eq(kiroUserConnections.userId, userId));
        throw err;
      }
    },
  };
}
