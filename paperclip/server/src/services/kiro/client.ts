/**
 * Minimal Kiro / AWS SSO token-refresh client, reimplemented in Node against
 * the public refresh endpoints. Used only to verify that an uploaded set of
 * credentials can obtain a fresh access token ("Test connection"). It does not
 * run or embed the kiro-gateway (AGPL) code.
 *
 *   Kiro IDE refresh:  https://prod.{region}.auth.desktop.kiro.dev/refreshToken
 *   AWS SSO OIDC:      https://oidc.{region}.amazonaws.com/token
 */
import type { KiroAuthToken, KiroSsoToken } from "./parse.js";

export class KiroApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "KiroApiError";
    this.status = status;
  }
}

const DEFAULT_REGION = "us-east-1";

function kiroRefreshUrl(region: string): string {
  return `https://prod.${region}.auth.desktop.kiro.dev/refreshToken`;
}

function awsSsoOidcUrl(region: string): string {
  return `https://oidc.${region}.amazonaws.com/token`;
}

async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new KiroApiError(
      `Could not reach ${new URL(url).host}: ${err instanceof Error ? err.message : String(err)}`,
      0,
    );
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // tolerate empty/non-JSON bodies
  }
  if (!res.ok) {
    const detail =
      (typeof data.message === "string" && data.message) ||
      (typeof data.error_description === "string" && data.error_description) ||
      (typeof data.error === "string" && data.error) ||
      "";
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new KiroApiError(`Kiro rejected the credentials (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
    }
    throw new KiroApiError(`Kiro refresh failed (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
  }
  return data;
}

/** Refresh a Kiro IDE token. Resolves when a new access token is returned. */
export async function refreshKiroToken(region: string, refreshToken: string): Promise<void> {
  const data = await postJson(kiroRefreshUrl(region || DEFAULT_REGION), { refreshToken });
  if (!data.accessToken && !data.access_token) {
    throw new KiroApiError("Kiro did not return an access token for the refresh token.", 502);
  }
}

/** Refresh an AWS SSO OIDC token with clientId/clientSecret/refreshToken. */
export async function refreshAwsSsoToken(
  region: string,
  clientId: string,
  clientSecret: string,
  refreshToken: string,
): Promise<void> {
  const data = await postJson(awsSsoOidcUrl(region || DEFAULT_REGION), {
    grantType: "refresh_token",
    clientId,
    clientSecret,
    refreshToken,
  });
  if (!data.accessToken && !data.access_token) {
    throw new KiroApiError("AWS SSO did not return an access token.", 502);
  }
}

/**
 * Verify a credential set by performing a real token refresh. Prefers the Kiro
 * IDE refresh token; falls back to AWS SSO OIDC when only clientId/clientSecret
 * are available. Returns the region used.
 */
export async function verifyKiroCredentials(auth: KiroAuthToken, sso: KiroSsoToken | null): Promise<string> {
  const region = auth.region ?? sso?.region ?? DEFAULT_REGION;
  if (auth.refreshToken) {
    await refreshKiroToken(region, auth.refreshToken);
    return region;
  }
  const clientId = sso?.clientId ?? auth.clientId;
  const clientSecret = sso?.clientSecret ?? auth.clientSecret;
  const refreshToken = sso?.refreshToken;
  if (clientId && clientSecret && refreshToken) {
    await refreshAwsSsoToken(region, clientId, clientSecret, refreshToken);
    return region;
  }
  throw new KiroApiError("No usable refresh credentials were found in the uploaded files.", 400);
}
