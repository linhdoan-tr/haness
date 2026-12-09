import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  countGitReposInDir,
  ensureWorkspaceDir,
  isManagedWorkspaceDir,
  projectWorkspaceRoot,
  provisionEmptyWorkspaceDir,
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

describe("provisionEmptyWorkspaceDir", () => {
  it("creates a plain directory with a README and NO git repo", async () => {
    const cwd = path.join(root, "a", "b", "ws1");
    await provisionEmptyWorkspaceDir(cwd, "My Project");
    expect((await stat(cwd)).isDirectory()).toBe(true);
    expect(existsSync(path.join(cwd, "README.md"))).toBe(true);
    // The workspace must NOT be a git repo.
    expect(existsSync(path.join(cwd, ".git"))).toBe(false);
  });
});

describe("ensureWorkspaceDir", () => {
  it("creates a missing directory, is idempotent, and never initializes git", async () => {
    const cwd = path.join(root, "local");
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(cwd, "file.txt"), "hello\n", "utf8");
    await ensureWorkspaceDir(cwd);
    await ensureWorkspaceDir(cwd); // second call must not throw or touch contents
    expect(await stat(path.join(cwd, "file.txt")).then(s => s.isFile())).toBe(true);
    expect(existsSync(path.join(cwd, ".git"))).toBe(false);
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
    await provisionEmptyWorkspaceDir(managed, "x");
    const outside = await mkdtemp(path.join(os.tmpdir(), "pwp-outside-"));
    await removeManagedWorkspaceDir(managed);
    await removeManagedWorkspaceDir(outside);
    await expect(stat(managed)).rejects.toThrow();
    expect((await stat(outside)).isDirectory()).toBe(true);
    await rm(outside, { recursive: true, force: true });
  });
});

describe("countGitReposInDir", () => {
  it("counts nested git repos (a workspace can contain many)", async () => {
    const ws = path.join(root, "ws");
    await mkdir(path.join(ws, "repoA", ".git"), { recursive: true });
    await mkdir(path.join(ws, "sub", "repoB", ".git"), { recursive: true });
    await mkdir(path.join(ws, "plainfolder"), { recursive: true });
    await writeFile(path.join(ws, "notes.txt"), "no repo here\n", "utf8");
    expect(await countGitReposInDir(ws)).toBe(2);
  });

  it("returns 0 for a non-git directory and for a missing path", async () => {
    const ws = path.join(root, "empty");
    await mkdir(ws, { recursive: true });
    await writeFile(path.join(ws, "a.txt"), "x", "utf8");
    expect(await countGitReposInDir(ws)).toBe(0);
    expect(await countGitReposInDir(path.join(root, "does-not-exist"))).toBe(0);
  });
});
