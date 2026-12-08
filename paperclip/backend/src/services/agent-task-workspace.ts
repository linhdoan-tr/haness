import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, realpath, readFile, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { projectWorkspaces, type Db } from "@paperclipai/db";
import type { AgentTaskExecution, AgentTaskStepEvidence } from "@paperclipai/shared";
import type { StorageService } from "../storage/types.js";
const exec=promisify(execFile);
export const git=async(cwd:string,args:string[]) => (await exec("git",["-c","core.hooksPath=",...args],{cwd,windowsHide:true,maxBuffer:2*1024*1024,timeout:60_000})).stdout.trim();
const workspaceRoot=()=>path.resolve(process.env.PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT||path.join(os.homedir(),".paperclip","agent-task-workspaces"));

export async function prepareTaskWorkspace(db:Db,companyId:string,runId:string,task:AgentTaskExecution["task"],existing?:AgentTaskExecution["workspace"],storage?:StorageService):Promise<NonNullable<AgentTaskExecution["workspace"]>> {
  const cwd=path.join(workspaceRoot(),companyId,runId,"worktree");
  if(existing) {
    if(existing.machine===os.hostname()&&existsSync(existing.cwd)) {
      const actual=await git(existing.cwd,["branch","--show-current"]);
      if(actual!==existing.branch) throw new Error("WORKSPACE_BRANCH_CHANGED");
      return existing;
    }
    if(!existing.bundleKey||!storage) throw new Error("WORKSPACE_RESTORE_REQUIRED: no portable workspace snapshot is available");
    const stored=await storage.getObject(companyId,existing.bundleKey);
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of stored.stream) { const bytes=Buffer.from(chunk);size+=bytes.length;if(size>128*1024*1024) throw new Error("WORKSPACE_BUNDLE_TOO_LARGE");chunks.push(bytes); }
    const body=Buffer.concat(chunks);
    if(createHash("sha256").update(body).digest("hex")!==existing.bundleSha256) throw new Error("WORKSPACE_BUNDLE_INTEGRITY_FAILED");
    await mkdir(path.dirname(cwd),{recursive:true});
    const bundle=path.join(path.dirname(cwd),"restore.bundle");await writeFile(bundle,body);
    if(existsSync(cwd)) throw new Error("WORKSPACE_RESTORE_TARGET_EXISTS");
    await exec("git",["clone","--branch",existing.branch,"--",bundle,cwd],{windowsHide:true,timeout:60_000});
    return {...existing,cwd,machine:os.hostname()};
  }
  if(!task.projectId) throw new Error("PROJECT_WORKSPACE_REQUIRED: link a project with a local Git repository");
  const sources=await db.select().from(projectWorkspaces).where(and(eq(projectWorkspaces.companyId,companyId),eq(projectWorkspaces.projectId,task.projectId))).orderBy(desc(projectWorkspaces.isPrimary));
  const source=task.repo?sources.find(w=>w.cwd===task.repo||w.repoUrl===task.repo):sources[0];
  if(!source?.cwd) throw new Error("PROJECT_WORKSPACE_REQUIRED: configure the project's local Git workspace");
  const repository=await realpath(source.cwd);
  await git(repository,["rev-parse","--show-toplevel"]);
  const ref=task.branch||source.repoRef||source.defaultRef||"HEAD";
  const baseCommit=await git(repository,["rev-parse","--verify","--end-of-options",`${ref}^{commit}`]);
  const branch=`codex/task-${runId}`;
  await mkdir(path.dirname(cwd),{recursive:true});
  if(existsSync(cwd)) throw new Error("WORKSPACE_TARGET_EXISTS: refusing to overwrite an unrecorded workspace");
  await git(repository,["worktree","add","-b",branch,cwd,baseCommit]);
  return {cwd,repository,branch,baseCommit,machine:os.hostname()};
}

/** Separate worktree per node; parallel agents never edit one working directory. */
export async function prepareNodeWorkspace(workspace:NonNullable<AgentTaskExecution["workspace"]>,stepId:string):Promise<string> {
  const cwd=path.join(path.dirname(workspace.cwd),"steps",stepId);
  if(existsSync(cwd)) return cwd;
  await mkdir(path.dirname(cwd),{recursive:true});
  await git(workspace.cwd,["worktree","add","-b",`${workspace.branch}-${stepId}`,cwd,"HEAD"]);
  return cwd;
}

export async function captureNodeChanges(cwd:string,baseCommit:string):Promise<NonNullable<AgentTaskStepEvidence["changes"]>> {
  const files=(await git(cwd,["status","--porcelain"])).split("\n").filter(Boolean);
  // Local commits are execution artifacts on an isolated branch, never pushed.
  if(files.length) {
    await git(cwd,["add","-A","--","."]);
    await git(cwd,["-c","user.name=Paperclip","-c","user.email=agent@paperclip.local","commit","-m","Record agent task execution output"]);
  }
  return {diff:(await git(cwd,["diff","--no-ext-diff","--no-textconv",`${baseCommit}...HEAD`])).slice(0,128_000),files:(await git(cwd,["diff","--name-only",`${baseCommit}...HEAD`])).split("\n").filter(Boolean),head:await git(cwd,["rev-parse","HEAD"]),capturedAt:new Date().toISOString()};
}

export async function mergeNodeChanges(workspace:NonNullable<AgentTaskExecution["workspace"]>,head:string) {
  try { await git(workspace.cwd,["-c","user.name=Paperclip","-c","user.email=agent@paperclip.local","merge","--no-edit",head]); }
  catch { await git(workspace.cwd,["merge","--abort"]).catch(()=>{});throw new Error("WORKSPACE_MERGE_CONFLICT: inspect retained node branches before continuing"); }
}

export async function snapshotWorkspace(workspace:NonNullable<AgentTaskExecution["workspace"]>,companyId:string,runId:string,storage?:StorageService) {
  const bundle=path.join(path.dirname(workspace.cwd),"checkpoint.bundle");
  // Replacing our own generated bundle is a bounded write inside the run directory.
  const {unlink}=await import("node:fs/promises");if(existsSync(bundle)) await unlink(bundle);
  await git(workspace.cwd,["bundle","create",bundle,workspace.branch]);
  if(!storage) return workspace;
  const body=await readFile(bundle);
  if(body.length>128*1024*1024) throw new Error("WORKSPACE_BUNDLE_TOO_LARGE");
  const stored=await storage.putFile({companyId,namespace:`agent-task-executions/${runId}`,originalFilename:"workspace.bundle",contentType:"application/octet-stream",body});
  return {...workspace,bundleKey:stored.objectKey,bundleSha256:stored.sha256,bundleStorage:storage.provider};
}

export async function runWorkspaceCommand(cwd:string,command:string,timeoutMs:number,signal?:AbortSignal):Promise<NonNullable<AgentTaskStepEvidence["command"]>> {
  const startedAt=new Date().toISOString();
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error("EXECUTION_CANCELLED"));return;}
    const child=spawn(command,{cwd,shell:true,windowsHide:true,detached:process.platform!=="win32",env:{...process.env,GIT_TERMINAL_PROMPT:"0"}});
    let stdout="",stderr="",timedOut=false;
    child.stdout?.on("data",chunk=>{stdout=(stdout+String(chunk)).slice(-128_000);});
    child.stderr?.on("data",chunk=>{stderr=(stderr+String(chunk)).slice(-128_000);});
    const terminate=()=>{
      timedOut=true;
      if(process.platform==="win32"&&child.pid) execFile("taskkill",["/pid",String(child.pid),"/T","/F"],{windowsHide:true});
      else if(child.pid) { try {process.kill(-child.pid,"SIGKILL");} catch {child.kill("SIGKILL");} }
    };
    signal?.addEventListener("abort",terminate,{once:true});
    const timer=setTimeout(terminate,timeoutMs);
    child.once("error",error=>{clearTimeout(timer);reject(error);});
    child.once("close",exitCode=>{clearTimeout(timer);signal?.removeEventListener("abort",terminate);resolve({value:command,exitCode:timedOut?null:exitCode,stdout,stderr:timedOut?`${stderr}\nCOMMAND_TIMEOUT — inspect effects before retry`:stderr,startedAt,finishedAt:new Date().toISOString()});});
  });
}

export async function collectArtifacts(cwd:string,files:string[],upload?:{storage:StorageService;companyId:string;runId:string}):Promise<NonNullable<AgentTaskStepEvidence["artifacts"]>> {
  const artifacts:NonNullable<AgentTaskStepEvidence["artifacts"]>=[];
  const root=await realpath(cwd);
  for(const file of files.slice(0,100)) {
    let target:string;
    try {target=await realpath(path.resolve(root,file));} catch(error) {if((error as NodeJS.ErrnoException).code==="ENOENT")continue;throw error;}
    const relative=path.relative(root,target);
    if(relative.startsWith("..")||path.isAbsolute(relative)) throw new Error("ARTIFACT_OUTSIDE_WORKSPACE");
    const info=await stat(target);if(!info.isFile()||info.size>20*1024*1024) continue;
    const body=await readFile(target);
    const stored=upload?await upload.storage.putFile({companyId:upload.companyId,namespace:`agent-task-executions/${upload.runId}/artifacts`,originalFilename:path.basename(file),contentType:"application/octet-stream",body}):undefined;
    artifacts.push({name:file,path:relative,sha256:createHash("sha256").update(body).digest("hex"),byteSize:info.size,capturedAt:new Date().toISOString(),...(stored?{objectKey:stored.objectKey}:{})});
  }
  return artifacts;
}
