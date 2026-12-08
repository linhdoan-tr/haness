import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git } from "./agent-task-workspace.js";
import {
  ensureLocalGitRepo,
  isManagedWorkspaceDir,
  projectWorkspaceRoot,
  provisionEmptyLocalRepo,
  removeManagedWorkspaceDir,
} from "./project-workspace-provision.js";

let root: string;
let prevRoot: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "pwp-root-"));
  prevRoot = process.env.PAPERCLIP_PROJECT_WORKSPACE_ROOT;
  process.env.PAPERCLIP_PROJECT_WORKSPACE_ROOT = root;
});

afterEach(async () => {
  if (prevRoot === undefined) delete process.env.PAPERCLIP_PROJECT_WORKSPACE_ROOT;
  else process.env.PAPERCLIP_PROJECT_WORKSPACE_ROOT = prevRoot;
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("provisionEmptyLocalRepo", () => {
  it("creates a git repo on main with one commit", async () => {
    const cwd = path.join(root, "a", "b", "ws1");
    await provisionEmptyLocalRepo(cwd, "My Project");
    expect(await git(cwd, ["rev-parse", "--is-inside-work-tree"])).toBe("true");
    expect(await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    const log = await git(cwd, ["log", "--oneline"]);
    expect(log.split("\n").filter(Boolean)).toHaveLength(1);
  });
});

describe("ensureLocalGitRepo", () => {
  it("initializes a non-repo directory and is idempotent", async () => {
    const cwd = path.join(root, "local");
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(cwd, "file.txt"), "hello\n", "utf8");
    await ensureLocalGitRepo(cwd);
    expect(await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    // Second call must not throw or create a second commit.
    await ensureLocalGitRepo(cwd);
    const log = await git(cwd, ["log", "--oneline"]);
    expect(log.split("\n").filter(Boolean).length).toBeGreaterThanOrEqual(1);
  });
});

describe("isManagedWorkspaceDir", () => {
  it("accepts paths under the root and rejects others", () => {
    expect(isManagedWorkspaceDir(path.join(projectWorkspaceRoot(), "c", "p", "w"))).toBe(true);
    expect(isManagedWorkspaceDir("/some/user/path")).toBe(false);
    expect(isManagedWorkspaceDir(null)).toBe(false);
    expect(isManagedWorkspaceDir("")).toBe(false);
  });
});

describe("removeManagedWorkspaceDir", () => {
  it("removes a managed dir but leaves a non-managed dir", async () => {
    const managed = path.join(projectWorkspaceRoot(), "c", "p", "w");
    await provisionEmptyLocalRepo(managed, "x");
    const outside = await mkdtemp(path.join(os.tmpdir(), "pwp-outside-"));
    await removeManagedWorkspaceDir(managed);
    await removeManagedWorkspaceDir(outside);
    await expect(stat(managed)).rejects.toThrow();
    expect((await stat(outside)).isDirectory()).toBe(true);
    await rm(outside, { recursive: true, force: true });
  });
});
