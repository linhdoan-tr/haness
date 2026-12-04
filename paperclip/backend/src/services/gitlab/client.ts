/**
 * Minimal GitLab REST client (API v4), authenticated with a personal access
 * token (sent as the PRIVATE-TOKEN header). Only the read calls the repository
 * linking feature needs are implemented.
 */

export interface GitlabCredentials {
  baseUrl: string;
  token: string;
}

export interface GitlabRepoSummary {
  id: string;
  name: string;
  pathWithNamespace: string;
  description: string | null;
  webUrl: string;
  defaultBranch: string | null;
  lastActivityAt: string | null;
}

export class GitlabApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "GitlabApiError";
    this.status = status;
  }
}

function normalizeBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

async function gitlabFetch(creds: GitlabCredentials, path: string, init?: RequestInit): Promise<unknown> {
  const url = `${normalizeBase(creds.baseUrl)}/api/v4${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        "PRIVATE-TOKEN": creds.token,
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new GitlabApiError(
      `Could not reach GitLab at ${normalizeBase(creds.baseUrl)}: ${err instanceof Error ? err.message : String(err)}`,
      0,
    );
  }
  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { message?: unknown; error?: unknown; error_description?: unknown };
      detail =
        (typeof body?.message === "string" && body.message) ||
        (typeof body?.error_description === "string" && body.error_description) ||
        (typeof body?.error === "string" && body.error) ||
        "";
    } catch {
      // non-JSON error body
    }
    if (res.status === 401 || res.status === 403) {
      throw new GitlabApiError("GitLab rejected the token (unauthorized). Check the token and its scopes (needs api or read_api).", res.status);
    }
    throw new GitlabApiError(`GitLab request failed (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
  }
  if (res.status === 204) return null;
  return res.json();
}

/** Verify a token by reading the authenticated user. Returns its username/name. */
export async function verifyCredentials(creds: GitlabCredentials): Promise<string> {
  const me = (await gitlabFetch(creds, "/user")) as { username?: string; name?: string } | null;
  return me?.name || me?.username || "GitLab account";
}

function mapRepo(raw: unknown): GitlabRepoSummary {
  const p = raw as {
    id: number | string;
    name?: string;
    path_with_namespace?: string;
    description?: string | null;
    web_url?: string;
    default_branch?: string | null;
    last_activity_at?: string | null;
  };
  return {
    id: String(p.id),
    name: p.name ?? p.path_with_namespace ?? String(p.id),
    pathWithNamespace: p.path_with_namespace ?? p.name ?? String(p.id),
    description: p.description ?? null,
    webUrl: p.web_url ?? "",
    defaultBranch: p.default_branch ?? null,
    lastActivityAt: p.last_activity_at ?? null,
  };
}

/**
 * List repositories the token can access (projects the user is a member of).
 * Optional `search` narrows by name/path. Returns up to `perPage` summaries.
 */
export async function listRepos(
  creds: GitlabCredentials,
  search?: string | null,
  perPage = 50,
): Promise<GitlabRepoSummary[]> {
  const params = new URLSearchParams({
    membership: "true",
    simple: "true",
    order_by: "last_activity_at",
    per_page: String(perPage),
  });
  if (search && search.trim()) params.set("search", search.trim());
  const data = (await gitlabFetch(creds, `/projects?${params.toString()}`)) as unknown[] | null;
  return (data ?? []).map(mapRepo);
}

/** Fetch a single repository by its numeric id. */
export async function getRepo(creds: GitlabCredentials, gitlabProjectId: string): Promise<GitlabRepoSummary> {
  const data = await gitlabFetch(creds, `/projects/${encodeURIComponent(gitlabProjectId)}`);
  return mapRepo(data);
}
