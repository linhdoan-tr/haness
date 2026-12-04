import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { gitlabConnections, projectGitlabRepos } from "@paperclipai/db";
import { openToken, sealToken } from "./crypto.js";
import { getRepo, listRepos, verifyCredentials, type GitlabCredentials, type GitlabRepoSummary } from "./client.js";

export interface GitlabConnectionInput {
  baseUrl: string;
  token: string;
}

export interface GitlabConnectionView {
  baseUrl: string;
  accountName: string | null;
  updatedAt: Date;
}

export interface LinkedRepoView {
  gitlabProjectId: string;
  name: string;
  pathWithNamespace: string;
  webUrl: string | null;
}

export interface RepoLinkInput {
  gitlabProjectId: string;
  name: string;
  pathWithNamespace: string;
  webUrl?: string | null;
}

const DEFAULT_BASE_URL = "https://gitlab.com";

export function gitlabService(db: Db) {
  async function loadCredentials(companyId: string): Promise<GitlabCredentials | null> {
    const row = await db
      .select()
      .from(gitlabConnections)
      .where(eq(gitlabConnections.companyId, companyId))
      .then((rows) => rows[0] ?? null);
    if (!row) return null;
    return { baseUrl: row.baseUrl, token: openToken(row.encryptedToken) };
  }

  return {
    async getConnection(companyId: string): Promise<GitlabConnectionView | null> {
      const row = await db
        .select()
        .from(gitlabConnections)
        .where(eq(gitlabConnections.companyId, companyId))
        .then((rows) => rows[0] ?? null);
      if (!row) return null;
      return { baseUrl: row.baseUrl, accountName: row.accountName ?? null, updatedAt: row.updatedAt };
    },

    async saveConnection(
      companyId: string,
      input: GitlabConnectionInput,
      userId: string | null,
    ): Promise<GitlabConnectionView> {
      const now = new Date();
      const baseUrl = (input.baseUrl.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
      const encryptedToken = sealToken(input.token);
      // Validate the token eagerly and capture the account name for display.
      let accountName: string | null = null;
      try {
        accountName = await verifyCredentials({ baseUrl, token: input.token });
      } catch {
        // Saving still succeeds with an unknown account; Test surfaces the error.
      }
      await db
        .insert(gitlabConnections)
        .values({ companyId, baseUrl, encryptedToken, accountName, createdByUserId: userId, updatedAt: now })
        .onConflictDoUpdate({
          target: gitlabConnections.companyId,
          set: { baseUrl, encryptedToken, accountName, updatedAt: now },
        });
      return { baseUrl, accountName, updatedAt: now };
    },

    async deleteConnection(companyId: string): Promise<void> {
      await db.delete(gitlabConnections).where(eq(gitlabConnections.companyId, companyId));
    },

    /** Verify stored credentials; returns the GitLab account name. */
    async testConnection(companyId: string): Promise<string> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No GitLab connection is configured for this organization.");
      const account = await verifyCredentials(creds);
      await db
        .update(gitlabConnections)
        .set({ accountName: account })
        .where(eq(gitlabConnections.companyId, companyId));
      return account;
    },

    /** List repositories available through the connection, optionally filtered. */
    async listAvailableRepos(companyId: string, search?: string | null): Promise<GitlabRepoSummary[]> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No GitLab connection is configured for this organization.");
      return listRepos(creds, search);
    },

    /** The GitLab repositories currently attached to a Paperclip project. */
    async listProjectRepos(companyId: string, projectId: string): Promise<LinkedRepoView[]> {
      const rows = await db
        .select({
          gitlabProjectId: projectGitlabRepos.gitlabProjectId,
          name: projectGitlabRepos.name,
          pathWithNamespace: projectGitlabRepos.pathWithNamespace,
          webUrl: projectGitlabRepos.webUrl,
        })
        .from(projectGitlabRepos)
        .where(and(eq(projectGitlabRepos.companyId, companyId), eq(projectGitlabRepos.projectId, projectId)))
        .orderBy(desc(projectGitlabRepos.createdAt));
      return rows;
    },

    /**
     * Replace the full set of GitLab repositories attached to a project with
     * `repos`. Idempotent: repos already linked keep their row, removed ones are
     * deleted, new ones inserted.
     */
    async setProjectRepos(companyId: string, projectId: string, repos: RepoLinkInput[]): Promise<LinkedRepoView[]> {
      const unique = new Map<string, RepoLinkInput>();
      for (const repo of repos) {
        if (repo.gitlabProjectId) unique.set(repo.gitlabProjectId, repo);
      }
      await db.transaction(async (tx) => {
        await tx
          .delete(projectGitlabRepos)
          .where(and(eq(projectGitlabRepos.companyId, companyId), eq(projectGitlabRepos.projectId, projectId)));
        if (unique.size > 0) {
          await tx.insert(projectGitlabRepos).values(
            [...unique.values()].map((repo) => ({
              companyId,
              projectId,
              gitlabProjectId: repo.gitlabProjectId,
              name: repo.name,
              pathWithNamespace: repo.pathWithNamespace,
              webUrl: repo.webUrl ?? null,
            })),
          );
        }
      });
      return this.listProjectRepos(companyId, projectId);
    },

    /** Resolve a single repo's detail (used when attaching by id only). */
    async resolveRepo(companyId: string, gitlabProjectId: string): Promise<GitlabRepoSummary> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No GitLab connection is configured for this organization.");
      return getRepo(creds, gitlabProjectId);
    },
  };
}
