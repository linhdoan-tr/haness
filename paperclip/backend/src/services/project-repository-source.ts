import type { CreateProject } from "@paperclipai/shared";
import type { Db } from "@paperclipai/db";
import { unprocessable } from "../errors.js";
import { normalizeProjectRepositoryUrl } from "./project-repositories.js";

export type RepositorySource = NonNullable<CreateProject["repositorySources"]>[number];
export interface RepositoryPreview {
  url: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  branches: string[];
  branchDiscoveryWarning?: string;
}

/** Called inside project creation's transaction; only safe identities leave this module. */
export async function attachDirectProjectRepositories(db: Db, input: {
  companyId: string; projectId: string; userId?: string | null; existingUrls: Set<string>;
  repositories: Array<RepositoryPreview & { baseBranch?: string; accessToken?: string }>;
}) {
  const [{ projectService }, { secretService }] = await Promise.all([import("./projects.js"), import("./secrets.js")]);
  const service = projectService(db);
  const result: Array<{ fullName: string; url: string }> = [];
  for (const repo of input.repositories) {
    if (input.existingUrls.has(repo.url.toLowerCase())) throw unprocessable("The same repository was added more than once.");
    input.existingUrls.add(repo.url.toLowerCase());
    const linked = await service.createWorkspace(input.projectId, {
      name: repo.fullName, repoUrl: repo.url, repoRef: repo.baseBranch || repo.defaultBranch || null,
      defaultRef: repo.baseBranch || repo.defaultBranch || null,
      metadata: { githubRepositoryUrl: repo.url, githubRepositoryPrivate: repo.private },
    });
    if (!linked) throw unprocessable("Could not add the project repository.");
    if (repo.accessToken && repo.private) {
      const secret = await secretService(db).create(input.companyId, {
        name: `Repository token ${linked.id}`, provider: "local_encrypted", value: repo.accessToken,
        providerMetadata: { purpose: "project_repository", projectId: input.projectId, workspaceId: linked.id, repositoryUrl: repo.url },
      }, { userId: input.userId });
      await service.updateWorkspace(input.projectId, linked.id, {
        metadata: { ...linked.metadata, githubRepositoryTokenSecretId: secret.id },
      });
    }
    result.push({ fullName: repo.fullName, url: repo.url });
  }
  return result;
}

/** Credentials are sent only to GitHub, never to a supplied host or redirect. */
export async function inspectProjectRepository(input: RepositorySource, fetcher: typeof fetch = fetch): Promise<RepositoryPreview> {
  const repository = normalizeProjectRepositoryUrl(input.url);
  const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
  if (input.accessToken) headers.Authorization = `Bearer ${input.accessToken}`;
  const prefix = `https://api.github.com/repos/${repository.fullName}`;
  async function read(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetcher(`${prefix}${path}`, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
    } catch { throw unprocessable("Could not reach GitHub. Try again."); }
    if (path === "/branches?per_page=100" && response.status === 409) {
      await response.body?.cancel();
      return [];
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw unprocessable(response.status === 404 || response.status === 401 || response.status === 403
        ? "Repository not found or access denied. Check the URL and provide an access token for a private repository."
        : "GitHub could not load this repository. Try again.");
    }
    try { return await response.json(); }
    catch { throw unprocessable("GitHub returned an invalid response. Try again."); }
  }
  const details = await read("") as { full_name?: string; private?: boolean; default_branch?: string | null } | null;
  if (details?.full_name?.toLowerCase() !== repository.fullName.toLowerCase() || typeof details.private !== "boolean") {
    throw unprocessable("GitHub returned incomplete repository details.");
  }
  if (details.private && !input.accessToken) throw unprocessable("An access token is required for this private repository.");
  let branches: string[] = [];
  let branchDiscoveryWarning: string | undefined;
  // Branch suggestions are optional. Saving a base ref never requires it to exist.
  if (!input.baseBranch) {
    try {
      const list = await read("/branches?per_page=100");
      if (!Array.isArray(list)) throw unprocessable("GitHub returned an invalid branch list.");
      branches = list.flatMap((item) => typeof item?.name === "string" ? [item.name] : []);
    } catch {
      branchDiscoveryWarning = "Branch suggestions could not be loaded. Enter a base branch name to continue.";
    }
  }
  return { ...repository, private: details.private, defaultBranch: typeof details.default_branch === "string" ? details.default_branch : "", branches,
    ...(branchDiscoveryWarning ? { branchDiscoveryWarning } : {}) };
}

/** A mutable workspace reference alone cannot authorize a different secret. */
export function repositoryTokenBindingMatches(
  secret: { companyId: string; status: string; providerMetadata: Record<string, unknown> | null } | null,
  input: { companyId: string; projectId: string; workspaceId: string; url: string },
): boolean {
  const binding = secret?.providerMetadata;
  return secret?.companyId === input.companyId && secret.status === "active"
    && binding?.purpose === "project_repository" && binding.projectId === input.projectId
    && binding.workspaceId === input.workspaceId && binding.repositoryUrl === input.url;
}
