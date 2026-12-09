/**
 * Auto-provision local directory workspaces for a project.
 *
 * A project workspace is a DIRECTORY (its `cwd`), not necessarily a Git repo; it may
 * contain zero or many nested Git repos. Agent tasks run through `prepareTaskWorkspace`,
 * which needs a project_workspaces row with a local `cwd`. Previously a fresh project had
 * none, so tasks failed with PROJECT_WORKSPACE_REQUIRED. This module makes a project
 * usable out of the box WITHOUT forcing Git on it:
 *   - a project created with no repository gets one empty local directory workspace
 *     (sourceType "non_git_path"), marked primary — no `git init`;
 *   - a local workspace with a user-supplied cwd just has its directory ensured to exist
 *     (its contents are never discarded and never git-initialized);
 *   - a git_repo (remote) workspace is cloned into a local cwd in the BACKGROUND, reusing
 *     the managed-checkout + Git-auth stack (a cloned remote is naturally a Git repo that
 *     then lives as a repo inside the workspace directory).
 *
 * Everything is best-effort: a provisioning failure is logged and never blocks project or
 * workspace creation. Runs at the route layer AFTER the DB transaction commits — never
 * inside a transaction (filesystem work is not transactional, and a clone can take minutes).
 */

import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { projectWorkspaces, type Db } from "@paperclipai/db";
import type { ProjectGitRepoCount } from "@paperclipai/shared";
import { materializeManagedProjectWorkspace } from "./managed-repository-checkout.js";
import { createGitRemoteAuthProvider } from "./git-credentials.js";

/** Root under which managed local workspaces live. One dir per workspace id. */
export function projectWorkspaceRoot(): string {
  return path.resolve(
    process.env.PAPERCLIP_PROJECT_WORKSPACE_ROOT ||
      path.join(os.homedir(), ".paperclip", "project-workspaces"),
  );
}

function managedWorkspaceDir(companyId: string, projectId: string, workspaceId: string): string {
  return path.join(projectWorkspaceRoot(), companyId, projectId, workspaceId);
}

/** True when `cwd` sits inside the managed root (so we may create/remove it). */
export function isManagedWorkspaceDir(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  const root = projectWorkspaceRoot();
  const resolved = path.resolve(cwd);
  return resolved === root || resolved.startsWith(root + path.sep);
}

/** Create an empty local directory workspace (NOT a Git repo) with a README seed. */
export async function provisionEmptyWorkspaceDir(cwd: string, title: string): Promise<void> {
  await mkdir(cwd, { recursive: true });
  await writeFile(path.join(cwd, "README.md"), `# ${title || "Project workspace"}\n`, "utf8");
}

/** Ensure a workspace directory exists, keeping its contents. Never initializes Git. */
export async function ensureWorkspaceDir(cwd: string): Promise<void> {
  await mkdir(cwd, { recursive: true });
}

/** Remove a managed local workspace directory (never touches user-supplied paths). */
export async function removeManagedWorkspaceDir(cwd: string | null | undefined): Promise<void> {
  if (!isManagedWorkspaceDir(cwd)) return;
  await rm(cwd!, { recursive: true, force: true }).catch(() => undefined);
}

type WorkspaceRow = typeof projectWorkspaces.$inferSelect;

const SKIPPED_SCAN_DIRS = new Set(["node_modules", ".venv", "__pycache__", ".turbo", ".next", "dist", "build"]);
const SCAN_LIMIT = 50_000;
const SCAN_MAX_DEPTH = 8;

/**
 * Count the nested Git repositories inside a workspace directory tree. A `.git` entry
 * (a directory for a normal repo, or a file for a gitlink/submodule) marks one repo; the
 * walk does not descend into a repo's `.git` or into heavy dirs, and is bounded by depth
 * and a visit cap so a huge tree never blocks the request.
 */
export async function countGitReposInDir(root: string): Promise<number> {
  if (!existsSync(root)) return 0;
  let repos = 0;
  let visited = 0;
  const pending: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (pending.length) {
    const { dir, depth } = pending.pop()!;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    if (entries.some(e => e.name === ".git")) { repos += 1; continue; } // a repo root; don't descend further
    for (const entry of entries) {
      if (++visited > SCAN_LIMIT) return repos;
      if (!entry.isDirectory() || SKIPPED_SCAN_DIRS.has(entry.name)) continue;
      if (depth + 1 <= SCAN_MAX_DEPTH) pending.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }
  return repos;
}

/**
 * How many Git repositories a project's workspace directories currently hold. Each
 * workspace directory is scanned for nested `.git` repos (see `countGitReposInDir`); a
 * workspace can hold zero, one, or many. This is the "how many repos are in this
 * workspace" check — it does NOT equate a workspace with a repo.
 */
export async function countProjectGitRepos(db: Db, companyId: string, projectId: string): Promise<ProjectGitRepoCount> {
  const rows = await db
    .select()
    .from(projectWorkspaces)
    .where(and(eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId)));
  const byWorkspace = await Promise.all(
    rows.map(async row => ({
      workspaceId: row.id,
      cwd: row.cwd,
      repos: row.cwd ? await countGitReposInDir(row.cwd) : 0,
    })),
  );
  return {
    workspaces: rows.length,
    gitRepos: byWorkspace.reduce((sum, w) => sum + w.repos, 0),
    byWorkspace,
  };
}

function logFailure(scope: string, workspaceId: string, error: unknown): void {
  // Best-effort: provisioning must never surface as a request error.
  console.error(`[project-workspace-provision] ${scope} failed for workspace ${workspaceId}: ${String(error).slice(0, 300)}`);
}

/** Clone a remote git_repo workspace into a managed local cwd, then persist the cwd. */
async function cloneRemoteWorkspace(db: Db, workspace: WorkspaceRow, responsibleUserId: string | null): Promise<void> {
  if (!workspace.repoUrl) return;
  const cwd = managedWorkspaceDir(workspace.companyId, workspace.projectId, workspace.id);
  await mkdir(path.dirname(cwd), { recursive: true });
  const resolveGitAuth = createGitRemoteAuthProvider(db, workspace.companyId, { responsibleUserId });
  await materializeManagedProjectWorkspace(cwd, {
    repoUrl: workspace.repoUrl,
    repoRef: workspace.repoRef ?? workspace.defaultRef ?? null,
    resolveGitAuth,
  });
  await db
    .update(projectWorkspaces)
    .set({ cwd, sourceType: "local_path", updatedAt: new Date() })
    .where(and(eq(projectWorkspaces.id, workspace.id), eq(projectWorkspaces.companyId, workspace.companyId)));
}

/**
 * Provision the local workspace(s) for a project after it (or a new workspace) was
 * created. Fast, safe work (empty dir, ensure-exists) is awaited; a remote clone is
 * kicked off in the background so the request returns immediately. Idempotent and
 * best-effort. Pass `only` to provision a single just-added workspace.
 */
export async function provisionProjectWorkspaces(
  db: Db,
  companyId: string,
  projectId: string,
  options: { responsibleUserId?: string | null; only?: string } = {},
): Promise<void> {
  const responsibleUserId = options.responsibleUserId ?? null;
  let rows: WorkspaceRow[];
  try {
    rows = await db
      .select()
      .from(projectWorkspaces)
      .where(and(eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId)));
  } catch (error) {
    logFailure("list", projectId, error);
    return;
  }

  // A project with no workspace at all gets one empty, primary local DIRECTORY (no Git).
  if (rows.length === 0 && !options.only) {
    const id = randomUUID();
    const cwd = managedWorkspaceDir(companyId, projectId, id);
    try {
      await provisionEmptyWorkspaceDir(cwd, "Local workspace");
      await db.insert(projectWorkspaces).values({
        id,
        companyId,
        projectId,
        name: "Local workspace",
        sourceType: "non_git_path",
        cwd,
        defaultRef: null,
        isPrimary: true,
      });
    } catch (error) {
      await removeManagedWorkspaceDir(cwd);
      logFailure("empty-workspace", id, error);
    }
    return;
  }

  const targets = options.only ? rows.filter(row => row.id === options.only) : rows;
  for (const workspace of targets) {
    try {
      if (workspace.cwd) {
        // Local directory (possibly user-supplied): ensure it exists, keep contents, no Git.
        await ensureWorkspaceDir(workspace.cwd);
      } else if (workspace.repoUrl) {
        // Remote repo: clone in the background so the request is not blocked for minutes.
        void cloneRemoteWorkspace(db, workspace, responsibleUserId).catch(error =>
          logFailure("clone", workspace.id, error),
        );
      }
    } catch (error) {
      logFailure("ensure", workspace.id, error);
    }
  }
}
