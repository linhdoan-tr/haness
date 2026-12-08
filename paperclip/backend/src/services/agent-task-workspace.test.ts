import { createStorageService } from "../storage/service.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import type { Db } from "@paperclipai/db";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { collectArtifacts, snapshotWorkspace, prepareTaskWorkspace, captureNodeChanges, git, prepareNodeWorkspace, runWorkspaceCommand, mergeNodeChanges } from "./agent-task-workspace.js";

describe("isolated task execution workspace",()=>{
  let root:string;
  beforeAll(async()=>{
    const testRoot=await mkdtemp(path.join(tmpdir(),"paperclip-execution-test-"));
    root=path.join(testRoot,"worktree");await mkdir(root);
    await git(root,["init"]);await writeFile(path.join(root,"README.md"),"initial\n");await git(root,["add","README.md"]);await git(root,["-c","user.name=Test","-c","user.email=test@paperclip.local","commit","-m","initial"]);
  });
  it("gives parallel steps distinct worktrees and retains a verifiable output",async()=>{
    const baseCommit=await git(root,["rev-parse","HEAD"]);
    const workspace={cwd:root,repository:root,baseCommit,branch:await git(root,["branch","--show-current"]),machine:"test"};
    const first=await prepareNodeWorkspace(workspace,"first");
    const second=await prepareNodeWorkspace(workspace,"second");
    expect(first).not.toBe(second);
    const result=await runWorkspaceCommand(first,`node -e "require('fs').writeFileSync('result.txt','verified');console.log('actual command output')"`,5000);
    expect(result.exitCode).toBe(0);expect(result.stdout).toContain("actual command output");
    await expect(readFile(path.join(second,"result.txt"))).rejects.toMatchObject({code:"ENOENT"});
    const changes=await captureNodeChanges(first,baseCommit);
    expect(changes.files).toContain("result.txt");expect(changes.diff).toContain("+verified");
    const artifacts=await collectArtifacts(first,changes.files);
    expect(artifacts[0].sha256).toBe(createHash("sha256").update("verified").digest("hex"));
    await mergeNodeChanges(workspace,changes.head);
    expect(await readFile(path.join(root,"result.txt"),"utf8")).toBe("verified");
  });
  it("records nonzero exit codes as execution evidence",async()=>{
    const result=await runWorkspaceCommand(root,`node -e "console.error('intentional failure');process.exit(7)"`,5000);
    expect(result.exitCode).toBe(7);expect(result.stderr).toContain("intentional failure");
  });
  it("does not follow artifact symlinks or paths outside the workspace",async()=>{
    await expect(collectArtifacts(root,["../"])).rejects.toThrow("ARTIFACT_OUTSIDE_WORKSPACE");
  });
  it("preserves deletion diffs without trying to upload removed files",async()=>{
    const cwd=await prepareNodeWorkspace({cwd:root,repository:root,baseCommit:await git(root,["rev-parse","HEAD"]),branch:await git(root,["branch","--show-current"]),machine:"test"},"delete");
    const base=await git(cwd,["rev-parse","HEAD"]);await rm(path.join(cwd,"README.md"));
    const changes=await captureNodeChanges(cwd,base);
    expect(changes.files).toContain("README.md");expect(await collectArtifacts(cwd,changes.files)).toEqual([]);
  });
  it("restores a verified portable Git bundle into a fresh workspace",async()=>{
    const companyId=randomUUID(),runId=randomUUID();
    const storage=createStorageService(createLocalDiskStorageProvider(path.join(path.dirname(root),"shared-storage")));
    const workspace={cwd:root,repository:root,baseCommit:await git(root,["rev-parse","HEAD"]),branch:await git(root,["branch","--show-current"]),machine:"source-machine"};
    const snapshot=await snapshotWorkspace(workspace,companyId,runId,storage);
    expect(snapshot.bundleKey).toBeTruthy();
    vi.stubEnv("PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT",path.join(path.dirname(root),"restored-runs"));
    try {
      const restored=await prepareTaskWorkspace({} as Db,companyId,runId,{title:"Restore",type:"Feature",spec:{},projectId:null,repo:null,branch:null},snapshot,storage);
      expect(restored.cwd).not.toBe(root);
      expect(await git(restored.cwd,["rev-parse","HEAD"])).toBe(workspace.baseCommit);
      expect(await readFile(path.join(restored.cwd,"result.txt"),"utf8")).toBe("verified");
      await expect(prepareTaskWorkspace({} as Db,companyId,randomUUID(),{title:"Restore",type:"Feature",spec:{},projectId:null,repo:null,branch:null},{...snapshot,bundleSha256:"incorrect"},storage)).rejects.toThrow("WORKSPACE_BUNDLE_INTEGRITY_FAILED");
    } finally {vi.unstubAllEnvs();}
  });

});
