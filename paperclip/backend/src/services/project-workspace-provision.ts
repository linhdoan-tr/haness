/**
 * Auto-provision local Git workspaces for a project.
 *
 * Agent tasks (workflow and single-agent) run through `prepareTaskWorkspace`, which
 * requires a project_workspaces row with a local `cwd` (a Git repo). Previously a
 * fresh project had none, so tasks failed with PROJECT_WORKSPACE_REQUIRED. This
 * module makes a project usable out of the box:
 *   - a project created with no repository gets one empty local_path workspace
 *     (an initialized Git repo on `main`), marked primary;
 *   - a local_path workspace with a user-supplied cwd is initialized as a Git repo
 *     if it is not one already (its existing contents are never discarded);
 *   - a git_repo (remote) workspace is cloned into a local cwd, in the BACKGROUND,
 *     reusing the managed-checkout + Git-auth stack (never a hand-rolled clone).
 *
 * Everything is best-effort: a provisioning failure is logged and never blocks
 * project or workspace creation. Runs at the route layer AFTER the DB transaction
 * commits — never inside a transaction (filesystem work is not transactional, and a
 * clone can take minutes).
 */

import { randomUUID } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { projectWorkspaces, type Db } from "@paperclipai/db";
import { git } from "./agent-task-workspace.js";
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

async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    await stat(cwd);
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    return true;
  } catch {
    return false;
  }
}

const COMMIT_IDENTITY = ["-c", "user.name=Paperclip", "-c", "user.email=agent@paperclip.local"];

/** Initialize an empty Git repo at `cwd` with a `main` branch and one commit. */
export async function provisionEmptyLocalRepo(cwd: string, title: string): Promise<void> {
  await mkdir(cwd, { recursive: true });
  await git(cwd, ["init"]);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path.join(cwd, "README.md"), `# ${title || "Project workspace"}\n`, "utf8");
  await git(cwd, ["add", "README.md"]);
  await git(cwd, [...COMMIT_IDENTITY, "commit", "-m", "Initial commit"]);
  await git(cwd, ["branch", "-M", "main"]);
}

/** Ensure a user-supplied directory is a Git repo on `main`, keeping its contents. */
export async function ensureLocalGitRepo(cwd: string): Promise<void> {
  if (await isGitRepo(cwd)) return;
  await mkdir(cwd, { recursive: true });
  await git(cwd, ["init"]);
  await git(cwd, ["add", "-A"]).catch(() => undefined);
  await git(cwd, [...COMMIT_IDENTITY, "commit", "--allow-empty", "-m", "Initial commit"]);
  await git(cwd, ["branch", "-M", "main"]);
}

/** Remove a managed local workspace directory (never touches user-supplied paths). */
export async function removeManagedWorkspaceDir(cwd: string | null | undefined): Promise<void> {
  if (!isManagedWorkspaceDir(cwd)) return;
  await rm(cwd!, { recursive: true, force: true }).catch(() => undefined);
}

type WorkspaceRow = typeof projectWorkspaces.$inferSelect;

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
 * created. Fast, safe work (empty init, local git-init) is awaited; a remote clone
 * is kicked off in the background so the request returns immediately. Idempotent and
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

  // A project with no workspace at all gets one empty, primary local repo.
  if (rows.length === 0 && !options.only) {
    const id = randomUUID();
    const cwd = managedWorkspaceDir(companyId, projectId, id);
    try {
      await provisionEmptyLocalRepo(cwd, "Local workspace");
      await db.insert(projectWorkspaces).values({
        id,
        companyId,
        projectId,
        name: "Local workspace",
        sourceType: "local_path",
        cwd,
        defaultRef: "main",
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
        // Local path (possibly user-supplied): ensure it is a Git repo, keep contents.
        await ensureLocalGitRepo(workspace.cwd);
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
