import { createStorageService } from "../storage/service.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import type { Db } from "@paperclipai/db";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { collectArtifacts, snapshotWorkspace, prepareTaskWorkspace, captureNodeChanges, prepareNodeWorkspace, runWorkspaceCommand, mergeNodeChanges } from "./agent-task-workspace.js";

// A workspace is a plain DIRECTORY (no Git). Isolation is a per-copy of that directory.
describe("git-free task execution workspace",()=>{
  let root:string;
  beforeAll(async()=>{
    const testRoot=await mkdtemp(path.join(tmpdir(),"paperclip-execution-test-"));
    root=path.join(testRoot,"worktree");await mkdir(root,{recursive:true});
    await writeFile(path.join(root,"README.md"),"initial\n");
  });
  it("gives parallel steps distinct directory copies and captures a verifiable change",async()=>{
    const workspace={cwd:root,machine:"test"};
    const first=await prepareNodeWorkspace(workspace,"first");
    const second=await prepareNodeWorkspace(workspace,"second");
    expect(first).not.toBe(second);
    const result=await runWorkspaceCommand(first,`node -e "require('fs').writeFileSync('result.txt','verified');console.log('actual command output')"`,5000);
    expect(result.exitCode).toBe(0);expect(result.stdout).toContain("actual command output");
    // Isolation: the parallel copy never sees the other's file.
    await expect(readFile(path.join(second,"result.txt"))).rejects.toMatchObject({code:"ENOENT"});
    const changes=await captureNodeChanges(first);
    expect(changes.files).toContain("result.txt");expect(changes.diff).toContain("+verified");
    const artifacts=await collectArtifacts(first,changes.files);
    expect(artifacts[0]!.sha256).toBe(createHash("sha256").update("verified").digest("hex"));
    await mergeNodeChanges(workspace,first);
    expect(await readFile(path.join(root,"result.txt"),"utf8")).toBe("verified");
  });
  it("records nonzero exit codes as execution evidence",async()=>{
    const result=await runWorkspaceCommand(root,`node -e "console.error('intentional failure');process.exit(7)"`,5000);
    expect(result.exitCode).toBe(7);expect(result.stderr).toContain("intentional failure");
  });
  it("copies the pinned profile directory and rejects a changed registration", async () => {
    vi.stubEnv("PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT", path.join(path.dirname(root), "profile-runs"));
    const db = { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [{ id: "chosen", name: "Chosen", cwd: root, repoUrl: null }] }) }) }) } as unknown as Db;
    const task = { title: "Pinned source", type: "development", spec: {}, projectId: "project", repo: "ignored legacy repo", branch: null, workspaceSource: { id: "chosen", name: "Chosen", cwd: root, repoUrl: null } };
    try {
      const copied = await prepareTaskWorkspace(db, "profile-test", randomUUID(), task);
      expect(await readFile(path.join(copied.cwd, "README.md"), "utf8")).toBe("initial\n");
      await expect(prepareTaskWorkspace(db, "profile-test", randomUUID(), { ...task, workspaceSource: { ...task.workspaceSource, cwd: root + "-changed" } })).rejects.toThrow("PROJECT_WORKSPACE_REQUIRED");
      await expect(prepareTaskWorkspace(db, "profile-test", randomUUID(), { ...task, workspaceSource: { ...task.workspaceSource, id: "removed" } })).rejects.toThrow("PROJECT_WORKSPACE_REQUIRED");
    } finally { vi.unstubAllEnvs(); }
  });
  it("does not follow artifact symlinks or paths outside the workspace",async()=>{
    await expect(collectArtifacts(root,["../"])).rejects.toThrow("ARTIFACT_OUTSIDE_WORKSPACE");
  });
  it("preserves deletion diffs without trying to upload removed files",async()=>{
    const cwd=await prepareNodeWorkspace({cwd:root,machine:"test"},"delete");
    await rm(path.join(cwd,"README.md"));
    const changes=await captureNodeChanges(cwd);
    expect(changes.files).toContain("README.md");expect(await collectArtifacts(cwd,changes.files)).toEqual([]);
  });
  it("flags a conflicting merge when another node already changed the same file",async()=>{
    const workspace={cwd:root,machine:"test"};
    const nodeA=await prepareNodeWorkspace(workspace,"conflict-a");
    const nodeB=await prepareNodeWorkspace(workspace,"conflict-b");
    await writeFile(path.join(nodeA,"shared.txt"),"from A\n");
    await writeFile(path.join(nodeB,"shared.txt"),"from B\n");
    await mergeNodeChanges(workspace,nodeA);
    await expect(mergeNodeChanges(workspace,nodeB)).rejects.toThrow("WORKSPACE_MERGE_CONFLICT");
  });
  it("restores a verified portable tar snapshot into a fresh workspace",async()=>{
    const companyId=randomUUID(),runId=randomUUID();
    const storage=createStorageService(createLocalDiskStorageProvider(path.join(path.dirname(root),"shared-storage")));
    const workspace={cwd:root,machine:"source-machine"};
    const snapshot=await snapshotWorkspace(workspace,companyId,runId,storage);
    expect(snapshot.snapshotKey).toBeTruthy();
    vi.stubEnv("PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT",path.join(path.dirname(root),"restored-runs"));
    try {
      const restored=await prepareTaskWorkspace({} as Db,companyId,runId,{title:"Restore",type:"Feature",spec:{},projectId:null,repo:null,branch:null},snapshot,storage);
      expect(restored.cwd).not.toBe(root);
      expect(await readFile(path.join(restored.cwd,"README.md"),"utf8")).toContain("initial");
      await expect(prepareTaskWorkspace({} as Db,companyId,randomUUID(),{title:"Restore",type:"Feature",spec:{},projectId:null,repo:null,branch:null},{...snapshot,snapshotSha256:"incorrect"},storage)).rejects.toThrow("WORKSPACE_SNAPSHOT_INTEGRITY_FAILED");
    } finally {vi.unstubAllEnvs();}
  });
});
