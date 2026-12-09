import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, realpath, readFile, writeFile, stat, lstat, readdir, rm, cp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extract as tarExtract, pack as tarPack } from "tar-stream";
import { and, desc, eq } from "drizzle-orm";
import { projectWorkspaces, type Db } from "@paperclipai/db";
import type { AgentTaskExecution, AgentTaskStepEvidence } from "@paperclipai/shared";
import type { StorageService } from "../storage/types.js";

const exec=promisify(execFile);
/**
 * A workspace is a plain directory (it may or may not be a Git repo, and may contain
 * nested Git repos). The agent-task runtime never relies on Git for isolation, change
 * capture, merging or portability: each run/node gets its OWN directory copy, changes
 * are captured by comparing the copy against a baseline, and portable restore uses a
 * tar snapshot. `git` stays exported only as a small helper for callers that genuinely
 * operate on a Git repo (e.g. tests); the pipeline below does not use it.
 */
export const git=async(cwd:string,args:string[]) => (await exec("git",["-c","core.hooksPath=",...args],{cwd,windowsHide:true,maxBuffer:2*1024*1024,timeout:60_000})).stdout.trim();

const workspaceRoot=()=>path.resolve(process.env.PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT||path.join(os.homedir(),".paperclip","agent-task-workspaces"));

// --- directory snapshot / diff helpers (Git-free) ---------------------------
// Directories never relevant to a task's own source changes; skipped from copies
// used for diffing, from manifests and from tar snapshots (kept in the live working
// copy so commands can still run against them).
const SKIPPED_DIRS=new Set([".git","node_modules",".venv","__pycache__",".turbo",".next","dist","build"]);
const SCAN_LIMIT=50_000;                 // bounded walk: never block on a huge tree
const MAX_DIFF_FILE_BYTES=512*1024;      // only emit a text diff for files up to this size
const MAX_DIFF_BYTES=128_000;            // total diff text retained (matches prior git cap)
const BASE_SUFFIX="__base";              // pristine fork copy, sibling of a node working dir

/** Bounded recursive walk of `root`, returning relative POSIX paths of regular files. */
async function listFiles(root:string):Promise<string[]> {
  const files:string[]=[];
  const pending=[root];let visited=0;
  while(pending.length) {
    const dir=pending.pop()!;
    let entries;
    try { entries=await readdir(dir,{withFileTypes:true}); } catch { continue; }
    for(const entry of entries) {
      if(++visited>SCAN_LIMIT) return files;
      const full=path.join(dir,entry.name);
      if(entry.isDirectory()) { if(!SKIPPED_DIRS.has(entry.name)) pending.push(full); continue; }
      if(entry.isFile()) files.push(path.relative(root,full).split(path.sep).join("/"));
    }
  }
  return files;
}

/** Content-hash manifest (relative path -> sha256) of a directory, skipping SKIPPED_DIRS. */
async function manifest(root:string):Promise<Map<string,string>> {
  const out=new Map<string,string>();
  if(!existsSync(root)) return out;
  for(const rel of await listFiles(root)) {
    try { out.set(rel,createHash("sha256").update(await readFile(path.join(root,rel))).digest("hex")); }
    catch { /* vanished mid-walk */ }
  }
  return out;
}

type ChangeKind="added"|"modified"|"removed";
interface Change { path:string; kind:ChangeKind; }

/** Compare a baseline manifest to the current tree and classify every difference. */
function diffManifests(before:Map<string,string>,after:Map<string,string>):Change[] {
  const changes:Change[]=[];
  for(const [rel,sha] of after) {
    const prior=before.get(rel);
    if(prior===undefined) changes.push({path:rel,kind:"added"});
    else if(prior!==sha) changes.push({path:rel,kind:"modified"});
  }
  for(const rel of before.keys()) if(!after.has(rel)) changes.push({path:rel,kind:"removed"});
  changes.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return changes;
}

async function readText(file:string):Promise<string|null> {
  try {
    const info=await stat(file);
    if(!info.isFile()||info.size>MAX_DIFF_FILE_BYTES) return null;
    const buf=await readFile(file);
    if(buf.includes(0)) return null;            // binary
    return buf.toString("utf8");
  } catch { return null; }
}

/** Minimal LCS-based unified diff for one text file (no Git). */
function unifiedDiff(rel:string,before:string|null,after:string|null):string {
  const a=before===null?[]:before.split("\n");
  const b=after===null?[]:after.split("\n");
  const n=a.length,m=b.length;
  // LCS length table.
  const lcs:number[][]=Array.from({length:n+1},()=>new Array<number>(m+1).fill(0));
  for(let i=n-1;i>=0;i--) for(let j=m-1;j>=0;j--) lcs[i]![j]=a[i]===b[j]?lcs[i+1]![j+1]!+1:Math.max(lcs[i+1]![j]!,lcs[i]![j+1]!);
  const lines:string[]=[`--- ${rel}`,`+++ ${rel}`];
  let i=0,j=0;
  while(i<n&&j<m) {
    if(a[i]===b[j]) { lines.push(` ${a[i]}`); i++; j++; }
    else if(lcs[i+1]![j]!>=lcs[i]![j+1]!) { lines.push(`-${a[i]}`); i++; }
    else { lines.push(`+${b[j]}`); j++; }
  }
  while(i<n) lines.push(`-${a[i++]}`);
  while(j<m) lines.push(`+${b[j++]}`);
  return lines.join("\n");
}

/** Recursively copy a directory tree. `skipHeavy` drops SKIPPED_DIRS (for diff baselines). */
async function copyTree(src:string,dst:string,skipHeavy=false):Promise<void> {
  await mkdir(path.dirname(dst),{recursive:true});
  await cp(src,dst,{recursive:true,...(skipHeavy?{filter:(from:string)=>!SKIPPED_DIRS.has(path.basename(from))}:{})});
}

// --- tar snapshot helpers (portable restore across machines, Git-free) ------
async function tarDirectory(root:string):Promise<Buffer> {
  const packer=tarPack();
  const chunks:Buffer[]=[];
  const collect=(async()=>{ for await(const chunk of packer) chunks.push(Buffer.from(chunk)); })();
  for(const rel of await listFiles(root)) {
    const body=await readFile(path.join(root,rel)).catch(()=>null);
    if(!body) continue;
    await new Promise<void>((resolve,reject)=>packer.entry({name:rel,size:body.length},body,err=>err?reject(err):resolve()));
  }
  packer.finalize();
  await collect;
  return Buffer.concat(chunks);
}

async function untarToDirectory(body:Buffer,root:string):Promise<void> {
  await mkdir(root,{recursive:true});
  const extractor=tarExtract();
  const run=(async()=>{
    for await(const entry of extractor) {
      const header=entry.header as {name:string};
      const rel=header.name.split("/").join(path.sep);
      const target=path.join(root,rel);
      const resolved=path.resolve(target);
      if(resolved!==path.resolve(root)&&!resolved.startsWith(path.resolve(root)+path.sep)) { entry.resume(); continue; }
      await mkdir(path.dirname(target),{recursive:true});
      const sink:Buffer[]=[];
      for await(const chunk of entry) sink.push(Buffer.from(chunk));
      await writeFile(target,Buffer.concat(sink));
    }
  })();
  await pipeline(Readable.from(body),extractor);
  await run;
}

// --- public workspace lifecycle --------------------------------------------

export async function prepareTaskWorkspace(db:Db,companyId:string,runId:string,task:AgentTaskExecution["task"],existing?:AgentTaskExecution["workspace"],storage?:StorageService):Promise<NonNullable<AgentTaskExecution["workspace"]>> {
  const cwd=path.join(workspaceRoot(),companyId,runId,"worktree");
  if(existing) {
    if(existing.machine===os.hostname()&&existsSync(existing.cwd)) return existing;
    if(!existing.snapshotKey||!storage) throw new Error("WORKSPACE_RESTORE_REQUIRED: no portable workspace snapshot is available");
    const stored=await storage.getObject(companyId,existing.snapshotKey);
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of stored.stream) { const bytes=Buffer.from(chunk);size+=bytes.length;if(size>256*1024*1024) throw new Error("WORKSPACE_SNAPSHOT_TOO_LARGE");chunks.push(bytes); }
    const body=Buffer.concat(chunks);
    if(existing.snapshotSha256&&createHash("sha256").update(body).digest("hex")!==existing.snapshotSha256) throw new Error("WORKSPACE_SNAPSHOT_INTEGRITY_FAILED");
    if(existsSync(cwd)) throw new Error("WORKSPACE_RESTORE_TARGET_EXISTS");
    await untarToDirectory(body,cwd);
    await writeBaseline(cwd);
    return {...existing,cwd,machine:os.hostname()};
  }
  if(!task.projectId) throw new Error("PROJECT_WORKSPACE_REQUIRED: link a project with a local directory workspace");
  const listSources=()=>db.select().from(projectWorkspaces).where(and(eq(projectWorkspaces.companyId,companyId),eq(projectWorkspaces.projectId,task.projectId!))).orderBy(desc(projectWorkspaces.isPrimary));
  let sources=await listSources();
  // "Assign a task -> get a workspace": a project with no local directory yet (e.g. one
  // created without adding any repository) gets a plain directory provisioned on demand so
  // the run can proceed. Best-effort; dynamic import avoids a static import cycle.
  if(!task.workspaceSource && !sources.some(w=>w.cwd)) {
    const {provisionProjectWorkspaces}=await import("./project-workspace-provision.js");
    await provisionProjectWorkspaces(db,companyId,task.projectId);
    sources=await listSources();
  }
  const source=task.workspaceSource
    ? sources.find(w=>w.id===task.workspaceSource!.id && w.cwd===task.workspaceSource!.cwd && w.repoUrl===task.workspaceSource!.repoUrl)
    : task.repo?sources.find(w=>w.cwd===task.repo||w.repoUrl===task.repo):sources.find(w=>w.cwd)??sources[0];
  if(!source?.cwd) throw new Error("PROJECT_WORKSPACE_REQUIRED: configure the project's local directory workspace");
  const sourceDir=await realpath(source.cwd);
  await mkdir(path.dirname(cwd),{recursive:true});
  if(existsSync(cwd)) throw new Error("WORKSPACE_TARGET_EXISTS: refusing to overwrite an unrecorded workspace");
  // Per-run directory copy: full isolation, so parallel tasks on one workspace never collide.
  await copyTree(sourceDir,cwd);
  await writeBaseline(cwd);
  return {cwd,machine:os.hostname()};
}

/** Separate directory copy per node; parallel agents never edit one working directory. */
export async function prepareNodeWorkspace(workspace:NonNullable<AgentTaskExecution["workspace"]>,stepId:string):Promise<string> {
  const cwd=path.join(path.dirname(workspace.cwd),"steps",stepId);
  if(existsSync(cwd)) return cwd;
  await copyTree(workspace.cwd,cwd);                 // live working copy (keeps node_modules etc.)
  await copyTree(workspace.cwd,cwd+BASE_SUFFIX,true); // pristine fork baseline for diffing (light)
  return cwd;
}

/** Record a pristine baseline next to `cwd`, so later captures/merges have a fork point. */
async function writeBaseline(cwd:string):Promise<void> {
  await copyTree(cwd,cwd+BASE_SUFFIX,true).catch(()=>undefined);
}

export async function captureNodeChanges(cwd:string):Promise<NonNullable<AgentTaskStepEvidence["changes"]>> {
  const baseDir=cwd+BASE_SUFFIX;
  const [before,after]=await Promise.all([manifest(baseDir),manifest(cwd)]);
  const changes=diffManifests(before,after);
  let diff="";
  for(const change of changes) {
    if(diff.length>=MAX_DIFF_BYTES) break;
    const beforeText=change.kind==="added"?null:await readText(path.join(baseDir,change.path));
    const afterText=change.kind==="removed"?null:await readText(path.join(cwd,change.path));
    diff+=(diff?"\n":"")+(beforeText===null&&afterText===null&&change.kind!=="removed"
      ? `--- ${change.path}\n+++ ${change.path}\n(binary or large file ${change.kind})`
      : unifiedDiff(change.path,beforeText,afterText));
  }
  const files=changes.map(c=>c.path);
  // `head` is a stable content id of the changeset (replaces the former git commit hash).
  const head=createHash("sha256").update(changes.map(c=>`${c.kind}:${c.path}:${after.get(c.path)??""}`).join("\n")).digest("hex");
  return {diff:diff.slice(0,MAX_DIFF_BYTES),files,head,capturedAt:new Date().toISOString()};
}

/**
 * Integrate a completed node's directory changes into the run workspace. Merges run one
 * at a time (the runtime serialises them), so this is the only writer. A path that a
 * different node already changed to different content is a conflict; the node copies are
 * retained for inspection.
 */
export async function mergeNodeChanges(workspace:NonNullable<AgentTaskExecution["workspace"]>,nodeCwd:string) {
  const baseDir=nodeCwd+BASE_SUFFIX;
  const [before,after]=await Promise.all([manifest(baseDir),manifest(nodeCwd)]);
  const changes=diffManifests(before,after);
  for(const change of changes) {
    const target=path.join(workspace.cwd,change.path);
    const forkSha=before.get(change.path)??null;           // content at the node's fork point
    const newSha=after.get(change.path)??null;             // content the node produced
    let currentSha:string|null=null;
    try { currentSha=createHash("sha256").update(await readFile(target)).digest("hex"); } catch { currentSha=null; }
    if(currentSha!==forkSha&&currentSha!==newSha) throw new Error("WORKSPACE_MERGE_CONFLICT: inspect retained node copies before continuing");
    if(currentSha===newSha) continue;                       // already applied by an identical change
    if(change.kind==="removed") { await rm(target,{force:true}).catch(()=>undefined); continue; }
    await mkdir(path.dirname(target),{recursive:true});
    await cp(path.join(nodeCwd,change.path),target);
  }
  // Keep the run baseline in step so the next node's merge sees the integrated state.
  await writeBaseline(workspace.cwd);
}

export async function snapshotWorkspace(workspace:NonNullable<AgentTaskExecution["workspace"]>,companyId:string,runId:string,storage?:StorageService) {
  if(!storage) return workspace;
  const body=await tarDirectory(workspace.cwd);
  if(body.length>256*1024*1024) throw new Error("WORKSPACE_SNAPSHOT_TOO_LARGE");
  const stored=await storage.putFile({companyId,namespace:`agent-task-executions/${runId}`,originalFilename:"workspace.tar",contentType:"application/x-tar",body});
  return {...workspace,snapshotKey:stored.objectKey,snapshotSha256:stored.sha256,snapshotStorage:storage.provider};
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
