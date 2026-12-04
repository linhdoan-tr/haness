/**
 * Parsing and validation for the two Kiro credential files a user uploads.
 * Kept deliberately small and provider-faithful (field names match the files
 * Kiro IDE / AWS SSO write): no third-party gateway code is used here.
 */

export class KiroCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KiroCredentialError";
  }
}

/** Kiro IDE auth token file (`kiro-auth-token.json`). */
export interface KiroAuthToken {
  refreshToken: string;
  accessToken?: string;
  profileArn?: string;
  region?: string;
  clientId?: string;
  clientSecret?: string;
  clientIdHash?: string;
}

/** AWS SSO OIDC cache file. */
export interface KiroSsoToken {
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  accessToken?: string;
  region?: string;
  startUrl?: string;
}

function asObject(raw: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new KiroCredentialError(`${label} is not valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new KiroCredentialError(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function parseAuthToken(raw: string): KiroAuthToken {
  const o = asObject(raw, "The Kiro auth token file");
  const refreshToken = str(o.refreshToken);
  if (!refreshToken) {
    throw new KiroCredentialError("The Kiro auth token file must contain a refreshToken.");
  }
  return {
    refreshToken,
    accessToken: str(o.accessToken),
    profileArn: str(o.profileArn),
    region: str(o.region),
    clientId: str(o.clientId),
    clientSecret: str(o.clientSecret),
    clientIdHash: str(o.clientIdHash),
  };
}

export function parseSsoToken(raw: string): KiroSsoToken {
  const o = asObject(raw, "The AWS SSO token file");
  const clientId = str(o.clientId);
  const clientSecret = str(o.clientSecret);
  const refreshToken = str(o.refreshToken);
  if (!refreshToken && !(clientId && clientSecret)) {
    throw new KiroCredentialError(
      "The AWS SSO token file must contain either a refreshToken or both clientId and clientSecret.",
    );
  }
  return {
    clientId,
    clientSecret,
    refreshToken,
    accessToken: str(o.accessToken),
    region: str(o.region),
    startUrl: str(o.startUrl),
  };
}

const DEFAULT_REGION = "us-east-1";

/** Non-secret metadata derived from the files, for display and later routing. */
export interface KiroMetadata {
  profileArn: string | null;
  region: string;
  accountLabel: string;
}

function accountFromArn(profileArn: string | undefined): string | null {
  // arn:aws:codewhisperer:us-east-1:123456789012:profile/abc123 → 123456789012
  const match = /:codewhisperer:[^:]*:(\d+):/.exec(profileArn ?? "");
  return match ? match[1]! : null;
}

export function deriveMetadata(auth: KiroAuthToken, sso: KiroSsoToken | null): KiroMetadata {
  const region = auth.region ?? sso?.region ?? DEFAULT_REGION;
  const account = accountFromArn(auth.profileArn);
  const accountLabel =
    account
      ? `AWS account ${account}`
      : sso?.startUrl
        ? sso.startUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "")
        : "Kiro account";
  return { profileArn: auth.profileArn ?? null, region, accountLabel };
}
