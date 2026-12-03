/**
 * Minimal Jira Cloud REST client (API v3), authenticated with an Atlassian
 * account email + API token (HTTP Basic). Only the read + transition calls the
 * tracking feature needs are implemented.
 */

export interface JiraCredentials {
  baseUrl: string;
  email: string;
  token: string;
}

export interface JiraIssueSummary {
  key: string;
  id: string;
  summary: string;
  status: string;
  statusCategory: string;
  issueType: string | null;
  priority: string | null;
  assignee: string | null;
  url: string;
}

export class JiraApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "JiraApiError";
    this.status = status;
  }
}

function authHeader(creds: JiraCredentials): string {
  return "Basic " + Buffer.from(`${creds.email}:${creds.token}`).toString("base64");
}

function normalizeBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

async function jiraFetch(creds: JiraCredentials, path: string, init?: RequestInit): Promise<unknown> {
  const url = `${normalizeBase(creds.baseUrl)}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Authorization: authHeader(creds),
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new JiraApiError(
      `Could not reach Jira at ${normalizeBase(creds.baseUrl)}: ${err instanceof Error ? err.message : String(err)}`,
      0,
    );
  }
  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { errorMessages?: string[]; errors?: Record<string, string> };
      detail =
        body?.errorMessages?.join("; ") ||
        (body?.errors ? Object.values(body.errors).join("; ") : "") ||
        "";
    } catch {
      // non-JSON error body
    }
    if (res.status === 401 || res.status === 403) {
      throw new JiraApiError("Jira rejected the email/token (unauthorized). Check the credentials.", res.status);
    }
    throw new JiraApiError(`Jira request failed (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
  }
  if (res.status === 204) return null;
  return res.json();
}

/** Verify credentials by reading the authenticated account. Returns its display name. */
export async function verifyCredentials(creds: JiraCredentials): Promise<string> {
  const me = (await jiraFetch(creds, "/rest/api/3/myself")) as {
    displayName?: string;
    emailAddress?: string;
  } | null;
  return me?.displayName || me?.emailAddress || "Jira account";
}

function mapIssue(creds: JiraCredentials, raw: unknown): JiraIssueSummary {
  const issue = raw as {
    key: string;
    id: string;
    fields?: {
      summary?: string;
      status?: { name?: string; statusCategory?: { key?: string } };
      issuetype?: { name?: string };
      priority?: { name?: string };
      assignee?: { displayName?: string } | null;
    };
  };
  const f = issue.fields ?? {};
  return {
    key: issue.key,
    id: issue.id,
    summary: f.summary ?? issue.key,
    status: f.status?.name ?? "Unknown",
    statusCategory: f.status?.statusCategory?.key ?? "undefined",
    issueType: f.issuetype?.name ?? null,
    priority: f.priority?.name ?? null,
    assignee: f.assignee?.displayName ?? null,
    url: `${normalizeBase(creds.baseUrl)}/browse/${issue.key}`,
  };
}

const ISSUE_FIELDS = "summary,status,issuetype,priority,assignee";

/** Search issues by JQL. Returns up to `maxResults` summaries. */
export async function searchIssues(
  creds: JiraCredentials,
  jql: string,
  maxResults = 50,
): Promise<JiraIssueSummary[]> {
  const body = JSON.stringify({ jql, maxResults, fields: ISSUE_FIELDS.split(",") });
  const data = (await jiraFetch(creds, "/rest/api/3/search/jql", { method: "POST", body })) as {
    issues?: unknown[];
  } | null;
  const issues = data?.issues ?? [];
  return issues.map((i) => mapIssue(creds, i));
}

/** Fetch a single issue by key. */
export async function getIssue(creds: JiraCredentials, key: string): Promise<JiraIssueSummary> {
  const data = await jiraFetch(creds, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${ISSUE_FIELDS}`);
  return mapIssue(creds, data);
}

export interface JiraTransition {
  id: string;
  name: string;
  toStatusCategory: string;
}

/** List the transitions currently available on an issue. */
export async function listTransitions(creds: JiraCredentials, key: string): Promise<JiraTransition[]> {
  const data = (await jiraFetch(creds, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`)) as {
    transitions?: Array<{ id: string; name: string; to?: { statusCategory?: { key?: string } } }>;
  } | null;
  return (data?.transitions ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    toStatusCategory: t.to?.statusCategory?.key ?? "undefined",
  }));
}

/** Execute a transition on an issue. */
export async function transitionIssue(creds: JiraCredentials, key: string, transitionId: string): Promise<void> {
  await jiraFetch(creds, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
    method: "POST",
    body: JSON.stringify({ transition: { id: transitionId } }),
  });
}
