import { createStorageService } from "../storage/service.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { and, eq } from "drizzle-orm";
import { createDb, companies, companyMemberships, authUsers, projects, projectWorkspaces, workflowDefinitions, agentTasks, agentTaskRuns, projectWorkspaceProfileVersions, projectWorkspaceContextSnapshots, type Db } from "@paperclipai/db";
import { startTestPostgresDatabase } from "@paperclipai/db/test-postgres-admin";
import { projectWorkspaceHubConfigSchema, workflowGraphSchema } from "@paperclipai/shared";
import { projectRoutes } from "../routes/projects.js";
import { agentTaskRoutes } from "../routes/agent-tasks.js";
import { closeTaskExecutions } from "./agent-task-runtime.js";
import { fingerprintWorkspaceDirectory } from "./project-workspace-fingerprint.js";

describe.runIf(!!process.env.PAPERCLIP_TEST_POSTGRES_ADMIN_URL)("workspace Hub HTTP and execution acceptance", () => {
  let isolated: Awaited<ReturnType<typeof startTestPostgresDatabase>>, db: Db, server: Server;
  let companyId: string, projectId: string, workspaceId: string, base: string, source: string;
  let profile: any, version: any, task: any;
  const author = "11111111-1111-4111-8111-111111111111", reviewer = "22222222-2222-4222-8222-222222222222";
  beforeAll(async () => {
    vi.stubEnv("PAPERCLIP_AGENT_TASK_RAG", "0");
    isolated = await startTestPostgresDatabase(process.env.PAPERCLIP_TEST_POSTGRES_ADMIN_URL!);
    db = createDb(isolated.connectionString);
    const temporary = await mkdtemp(path.join(os.tmpdir(), "paperclip-hub-")); source = path.join(temporary, "source"); await mkdir(source); await writeFile(path.join(source, "README.md"), "Original source\n");
    vi.stubEnv("PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT", path.join(temporary, "runs"));
    const [company] = await db.insert(companies).values({name: "Hub acceptance", issuePrefix: "HUB"}).returning(); companyId = company.id;
    const [project] = await db.insert(projects).values({companyId, name: "Hub acceptance"}).returning(); projectId = project.id;
    const [workspace] = await db.insert(projectWorkspaces).values({companyId, projectId, name: "Source directory", cwd: source, sourceType: "non_git_path", isPrimary: true}).returning(); workspaceId = workspace.id;
    await db.insert(authUsers).values([author,reviewer,"viewer"].map((id,index)=>({id,name:id,email:`hub-${index}@example.test`,createdAt:new Date(),updatedAt:new Date()})));
    await db.insert(companyMemberships).values([{companyId,principalType:"user",principalId:author,membershipRole:"owner",status:"active"},{companyId,principalType:"user",principalId:reviewer,membershipRole:"admin",status:"active"}]);
    await db.insert(companyMemberships).values({companyId, principalType: "user", principalId: "viewer", membershipRole: "viewer", status: "active"});
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
      const role = req.headers["x-fixture-role"];
      (req as unknown as {actor: unknown}).actor = role === "local" ? {type:"board",source:"local_implicit",userId:"local-board"} : role === "foreign" ? {type: "board", userId: "outsider", source: "session", companyIds: []} : role === "viewer" ? {type: "board", userId: "viewer", source: "session", companyIds: [companyId]} : {type: "board", source: "session", companyIds:[companyId], userId: role === "reviewer" ? reviewer : author}; next();
    });
    app.use("/api", projectRoutes(db)); app.use("/api", agentTaskRoutes(db, {checkpointUrl: isolated.connectionString,localTrusted:true,storage:createStorageService(createLocalDiskStorageProvider(path.join(temporary,"storage")))}));
    app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.status ?? 500).json({error: error.message, details: error.details}));
    server = app.listen(0, "127.0.0.1"); await new Promise<void>(resolve => server.once("listening", resolve)); base = `http://127.0.0.1:${(server.address() as {port: number}).port}/api`;
  }, 90000);
  afterAll(async () => {
    try {
      if(process.env.PAPERCLIP_HUB_EVIDENCE_DIR && server) {
        const profiles=await json(route("/workspace-profiles"));
        const records=await Promise.all(profiles.map(async(profile:any)=>({profileId:profile.id,versions:await json(route(`/workspace-profiles/${profile.id}/versions`)),changes:await json(route(`/workspace-profiles/${profile.id}/changes`))})));
        const summary=await json(route("/workspace-hub"));
        const [company]=await db.select().from(companies).where(eq(companies.id,companyId));
        const project=await json(route(""));
        const snapshots=await db.select().from(projectWorkspaceContextSnapshots).where(eq(projectWorkspaceContextSnapshots.projectId,projectId));
        const directory=process.env.PAPERCLIP_HUB_EVIDENCE_DIR;
        await mkdir(directory,{recursive:true});await writeFile(path.join(directory,"ui-state.json"),JSON.stringify({company,project,summary,profiles,records,snapshots},null,2));
      }
    } finally {
      if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));
      if(isolated){await closeTaskExecutions(isolated.connectionString);await isolated.cleanup();}
      vi.unstubAllEnvs();
    }
  });
  async function request(route: string, body?: unknown, role = "author", method = body === undefined ? "GET" : "POST") { return fetch(base + route, {method, headers: {"content-type": "application/json", "x-fixture-role": role}, ...(body === undefined ? {} : {body: JSON.stringify(body)})}); }
  async function json(route: string, body?: unknown, role = "author", method?: string) { const response = await request(route, body, role, method); const value = await response.json(); expect(response.ok, JSON.stringify(value)).toBe(true); return value; }
  const route = (suffix: string) => `/projects/${projectId}${suffix}`;
  async function waitRun(id: string, status: string) { let result: any; await vi.waitFor(async () => { result = await json(`/agent-task-runs/${id}`); expect(result.status, result.error).toBe(status); }, {timeout: 20000, interval: 30}); return result; }
  it("requires a different authorized human, exact configuration approval and one publish winner", async () => {
    const config = {name: "Backend", description: null, taskType: "development", repositoryWorkspaceIds: [workspaceId], contextInstructions: "Use the project conventions.", hub: projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1", resources: [{id: "rules", kind: "instruction", name: "Project rules", revision: "1", content: "Write tests for behavior.", mandatory: true, status: "verified"}]})};
    profile = await json(route("/workspace-profiles"), {profileKey: "backend", isPrimary: true, config});
    expect((await request(route(`/workspace-profiles/${profile.id}/publish`), {expectedDraftRevision: 1})).status).toBe(409);
    const change = await json(route(`/workspace-profiles/${profile.id}/changes`), {expectedDraftRevision: 1, reason: "Initial baseline"});
    expect((await request(route(`/workspace-changes/${change.id}/review`), {decision: "approved", configHash: change.configHash, reason: "Self review"})).status).toBe(403);
    expect((await request(route(`/workspace-changes/${change.id}/review`), {decision: "approved", configHash: "a".repeat(64), reason: "Wrong hash"}, "reviewer")).status).toBe(409);
    await json(route(`/workspace-changes/${change.id}/review`), {decision: "approved", configHash: change.configHash, reason: "Reviewed exact configuration"}, "reviewer");
    const attempts = await Promise.all([request(route(`/workspace-profiles/${profile.id}/publish`), {expectedDraftRevision: 1, changeRequestId: change.id}), request(route(`/workspace-profiles/${profile.id}/publish`), {expectedDraftRevision: 1, changeRequestId: change.id}, "reviewer")]);
    expect(attempts.map(result => result.status).sort()).toEqual([201, 409]); version = await attempts.find(result => result.status === 201)!.json();
  });
  it("denies viewer mutations and cross-company metadata even when calling HTTP directly", async () => {
    expect((await request(route("/workspace-hub"), undefined, "foreign")).status).toBeGreaterThanOrEqual(400);
    expect((await request(route("/workspace-revocations"), {versionId: version.id, reason: "Viewer must not revoke"}, "viewer")).status).toBe(403);
    expect((await request(route(`/workspace-profiles/${profile.id}/draft`), {expectedDraftRevision: 2, config: version.config}, "viewer", "PATCH")).status).toBe(403);
  });
  it("re-resolves changed source before admission, then pins context in the admitted run", async () => {
    const [workflow] = await db.insert(workflowDefinitions).values({companyId, name: "Controlled command", taskType: "Feature Development", graph: workflowGraphSchema.parse({nodes: [{id: "write", name: "Write output", type: "command", command: `node -e "require('fs').writeFileSync('result.txt','verified')"`}], edges: []})}).returning();
    const [created] = await db.insert(agentTasks).values({companyId, projectId, workflowDefinitionId: workflow.id, title: "Context-bound execution", type: "Feature Development"}).returning(); task = created;
    expect((await request(`/agent-tasks/${task.id}/runs`, {})).status).toBe(400);
    const preview = await json(route("/context-previews"), {versionId: version.id, repositoryWorkspaceId: workspaceId, taskId: task.id});
    expect(preview.manifest.blockers).toEqual([]); expect(preview.manifest.repositories[0].directoryHash).toBe(await fingerprintWorkspaceDirectory(source));
    await writeFile(path.join(source, "README.md"), "Changed after preview\n");
    expect((await request(`/agent-tasks/${task.id}/runs`, {workspaceProfileVersionId: version.id, repositoryWorkspaceId: workspaceId, contextPreviewId: preview.id, contextPreviewHash: preview.hash})).status).toBe(409);
    expect((await db.select().from(agentTaskRuns).where(eq(agentTaskRuns.taskId, task.id))).length).toBe(0);
    const confirmed = await json(route("/context-previews"), {versionId: version.id, repositoryWorkspaceId: workspaceId, taskId: task.id});
    const run = await json(`/agent-tasks/${task.id}/runs`, {workspaceProfileVersionId: version.id, repositoryWorkspaceId: workspaceId, contextPreviewId: confirmed.id, contextPreviewHash: confirmed.hash});
    await waitRun(run.id, "needs_review");
    const frozen = await json(`/agent-task-runs/${run.id}`); expect(frozen.execution.workspaceContext.hash).toBe(confirmed.hash);
    await json(route("/workspace-revocations"), {versionId: version.id, reason: "Emergency revoke test"}, "reviewer");
    await json(`/agent-task-runs/${run.id}/approve`, {});
    const failed = await waitRun(run.id, "failed"); expect(failed.error).toContain("WORKSPACE_AUTHORIZATION_REVOKED");
    expect(failed.steps[0].evidence.command).toBeUndefined();
    expect(failed.execution.workspaceContext.hash).toBe(confirmed.hash);
  }, 40000);
  it("prepares rollback as a new draft while preserving the current pointer and live denies", async () => {
    const restored = await json(route(`/workspace-profiles/${profile.id}/rollback`), {versionId: version.id, expectedDraftRevision: 2, reason: "Prepare a reviewed rollback"}, "reviewer");
    expect(restored.currentPublishedVersion).toBe(1); expect(restored.draftRevision).toBe(3);
    const summary = await json(route("/workspace-hub")); expect(summary.authEpoch).toBe(2); expect(summary.revokedVersionIds).toContain(version.id);
    const versions = await db.select().from(projectWorkspaceProfileVersions).where(and(eq(projectWorkspaceProfileVersions.companyId, companyId), eq(projectWorkspaceProfileVersions.profileId, profile.id)));
    expect(versions).toHaveLength(1);
  });
  it("preserves optimistic task edits and hides private-project tasks and runs", async()=>{
    const [item]=await db.insert(agentTasks).values({companyId,projectId,title:"Concurrent edits",type:"Feature Development"}).returning();
    const attempts=await Promise.all([request(`/agent-tasks/${item.id}`,{title:"First edit",expectedRevision:1},"author","PATCH"),request(`/agent-tasks/${item.id}`,{title:"Second edit",expectedRevision:1},"reviewer","PATCH")]);
    expect(attempts.map(response=>response.status).sort()).toEqual([200,412]);
    const get=await request(`/agent-tasks/${item.id}`);expect(get.headers.get("etag")).toBe('"task-2"');
    expect((await request(`/agent-tasks/${item.id}`,{title:"Missing precondition"},"author","PATCH")).status).toBe(428);
    const [hidden]=await db.insert(projects).values({companyId,name:"Hidden project",visibility:"private",privacyOwnerUserId:reviewer}).returning();
    const [hiddenTask]=await db.insert(agentTasks).values({companyId,projectId:hidden.id,title:"Private title",type:"Feature Development"}).returning();
    const [hiddenRun]=await db.insert(agentTaskRuns).values({companyId,taskId:hiddenTask.id,status:"failed"}).returning();
    expect((await request(`/agent-tasks/${hiddenTask.id}`,undefined,"viewer")).status).toBe(404);
    expect((await request(`/agent-task-runs/${hiddenRun.id}`,undefined,"viewer")).status).toBe(404);
    const visible=await json(`/companies/${companyId}/agent-tasks`,undefined,"viewer");
    expect(visible.some((candidate:any)=>candidate.id===hiddenTask.id)).toBe(false);
  });
  it("deduplicates admission, pins v1 across v2 publication, and requires independent evidence review",async()=>{
    const nextProfile=await json(route("/workspace-profiles"),{profileKey:"independent",isPrimary:false,config:{...version.config,name:"Independent work"}});
    const change=await json(route(`/workspace-profiles/${nextProfile.id}/changes`),{expectedDraftRevision:1,reason:"New execution baseline"});
    await json(route(`/workspace-changes/${change.id}/review`),{decision:"approved",configHash:change.configHash,reason:"Reviewed"},"reviewer");
    const baseline=await json(route(`/workspace-profiles/${nextProfile.id}/publish`),{expectedDraftRevision:1,changeRequestId:change.id});
    const [item]=await db.insert(agentTasks).values({companyId,projectId,title:"Governed completion",type:"Feature Development",workflowDefinitionId:task.workflowDefinitionId}).returning();
    const preview=await json(route("/context-previews"),{versionId:baseline.id,repositoryWorkspaceId:workspaceId,taskId:item.id});
    const input={workspaceProfileVersionId:baseline.id,repositoryWorkspaceId:workspaceId,contextPreviewId:preview.id,contextPreviewHash:preview.hash,idempotencyKey:"acceptance-idempotency"};
    const admitted=await Promise.all([json(`/agent-tasks/${item.id}/runs`,input),json(`/agent-tasks/${item.id}/runs`,input)]);
    expect(admitted[0].id).toBe(admitted[1].id);
    expect(await db.select().from(agentTaskRuns).where(eq(agentTaskRuns.taskId,item.id))).toHaveLength(1);
    await waitRun(admitted[0].id,"needs_review");
    await json(route(`/workspace-profiles/${nextProfile.id}/draft`),{expectedDraftRevision:2,config:{...baseline.config,contextInstructions:"New v2 instructions"}},"author","PATCH");
    const upgrade=await json(route(`/workspace-profiles/${nextProfile.id}/changes`),{expectedDraftRevision:3,reason:"Upgrade baseline"});
    await json(route(`/workspace-changes/${upgrade.id}/review`),{decision:"approved",configHash:upgrade.configHash,reason:"Reviewed v2"},"reviewer");
    const v2=await json(route(`/workspace-profiles/${nextProfile.id}/publish`),{expectedDraftRevision:3,changeRequestId:upgrade.id});expect(v2.version).toBe(2);
    const pinned=await json(`/agent-task-runs/${admitted[0].id}`);expect(pinned.execution.workspaceContext.hash).toBe(preview.hash);expect(pinned.execution.workspaceProfile.version).toBe(1);
    await json(`/agent-task-runs/${admitted[0].id}/approve`,{});
    const done=await waitRun(admitted[0].id,"completed");
    const before=await json(`/agent-tasks/${item.id}`);expect(before.status).toBe("needs_review");
    expect((await request(`/agent-tasks/${item.id}`,{status:"completed",expectedRevision:before.revision},"author","PATCH")).status).toBe(403);
    expect((await request(route(`/executions/${done.id}/review`),{evidenceHash:done.evidenceHash,reason:"Self review"})).status).toBe(403);
    expect((await request(route(`/executions/${done.id}/review`),{evidenceHash:"a".repeat(64),reason:"Wrong evidence"},"reviewer")).status).toBe(409);
    const changed=await json(`/agent-tasks/${item.id}`,{expectedRevision:before.revision,spec:{...before.spec,criteria:"New acceptance criterion"}},"author","PATCH");
    expect((await request(route(`/executions/${done.id}/review`),{evidenceHash:done.evidenceHash,reason:"Evidence for old scope"},"reviewer")).status).toBe(409);
    await json(`/agent-tasks/${item.id}`,{expectedRevision:changed.revision,spec:before.spec},"author","PATCH");
    await json(route(`/executions/${done.id}/review`),{evidenceHash:done.evidenceHash,reason:"Evidence accepted for local pilot"},"reviewer");
    expect((await json(`/agent-tasks/${item.id}`)).status).toBe("completed");
    const accepted=await json(`/agent-tasks/${item.id}`);
    const reprioritized=await json(`/agent-tasks/${item.id}`,{expectedRevision:accepted.revision,priority:"high"},"author","PATCH");expect(reprioritized.status).toBe("completed");
    expect((await request(`/agent-tasks/${item.id}`,{expectedRevision:accepted.revision,spec:{...accepted.spec,criteria:"Stale completed edit"}},"author","PATCH")).status).toBe(412);
    expect((await request(`/agent-tasks/${item.id}`,{expectedRevision:reprioritized.revision,spec:{...accepted.spec,criteria:"Different scope after completion"}},"author","PATCH")).status).toBe(403);
    expect((await json(`/agent-tasks/${item.id}/runs`,input)).id).toBe(done.id);
    expect((await request(`/agent-tasks/${item.id}/runs`,{...input,model:"other-model"})).status).toBe(409);
  },40000);
  it("invalidates a configuration review when its draft changes",async()=>{
    const draft=await json(route(`/workspace-profiles/${profile.id}/draft`),{expectedDraftRevision:3,config:{...version.config,name:"Changed draft"}},"author","PATCH");
    const change=await json(route(`/workspace-profiles/${profile.id}/changes`),{expectedDraftRevision:draft.draftRevision,reason:"Review draft"});
    const newer=await json(route(`/workspace-profiles/${profile.id}/draft`),{expectedDraftRevision:draft.draftRevision,config:{...version.config,name:"Changed again"}},"author","PATCH");
    expect((await request(route(`/workspace-changes/${change.id}/review`),{decision:"approved",configHash:change.configHash,reason:"Stale review"},"reviewer")).status).toBe(409);
    expect((await request(route(`/workspace-profiles/${profile.id}/draft`),{expectedDraftRevision:draft.draftRevision,config:version.config},"reviewer","PATCH")).status).toBe(412);
    expect(newer.draftRevision).toBe(draft.draftRevision+1);
  });

  it("invalidates a preview when a nested workflow changes under the same subflow ID",async()=>{
    const versions=await db.select().from(projectWorkspaceProfileVersions).where(eq(projectWorkspaceProfileVersions.companyId,companyId));
    const baseline=versions.find(candidate=>candidate.version===2)!;
    const [child]=await db.insert(workflowDefinitions).values({companyId,name:"Nested implementation",taskType:"Feature Development",graph:workflowGraphSchema.parse({nodes:[{id:"work",name:"Work",type:"command",command:"echo initial"}],edges:[]})}).returning();
    const [parent]=await db.insert(workflowDefinitions).values({companyId,name:"Nested plan",taskType:"Feature Development",graph:workflowGraphSchema.parse({nodes:[{id:"child",name:"Child",type:"subflow",subflowId:child.id}],edges:[]})}).returning();
    const [item]=await db.insert(agentTasks).values({companyId,projectId,title:"Nested context",type:"Feature Development",workflowDefinitionId:parent.id}).returning();
    const before=await json(route("/context-previews"),{versionId:baseline.id,repositoryWorkspaceId:workspaceId,taskId:item.id});
    expect(before.manifest.workflowHash).toMatch(/^[a-f0-9]{64}$/);
    await db.update(workflowDefinitions).set({graph:workflowGraphSchema.parse({nodes:[{id:"work",name:"Work",type:"command",command:"echo changed"}],edges:[]})}).where(eq(workflowDefinitions.id,child.id));
    expect((await request(`/agent-tasks/${item.id}/runs`,{workspaceProfileVersionId:baseline.id,repositoryWorkspaceId:workspaceId,contextPreviewId:before.id,contextPreviewHash:before.hash})).status).toBe(409);
    expect(await db.select().from(agentTaskRuns).where(eq(agentTaskRuns.taskId,item.id))).toHaveLength(0);
    const after=await json(route("/context-previews"),{versionId:baseline.id,repositoryWorkspaceId:workspaceId,taskId:item.id});
    expect(after.manifest.workflowHash).not.toBe(before.manifest.workflowHash);
    expect(after.manifest.repositories).toEqual(before.manifest.repositories);
  });
  it("redacts restricted resource metadata and never treats role defaults as ACL",async()=>{
    const config={...version.config,name:"Restricted context",hub:projectWorkspaceHubConfigSchema.parse({schemaVersion:"hub.workspace/v1",resources:[{id:"restricted",kind:"instruction",name:"Hidden material",reference:"private/document",content:"Hidden content",revision:"1",classification:"restricted",mandatory:true,status:"verified"}]})};
    const created=await json(route("/workspace-profiles"),{profileKey:"restricted",isPrimary:false,config});
    const change=await json(route(`/workspace-profiles/${created.id}/changes`),{expectedDraftRevision:1,reason:"Restricted metadata fixture"});
    await json(route(`/workspace-changes/${change.id}/review`),{decision:"approved",configHash:change.configHash,reason:"Review metadata only"},"reviewer");
    const baseline=await json(route(`/workspace-profiles/${created.id}/publish`),{expectedDraftRevision:1,changeRequestId:change.id});
    const list=await json(route("/workspace-profiles"),undefined,"viewer");
    const visible=list.find((candidate:any)=>candidate.id===created.id);
    expect(JSON.stringify(visible)).not.toContain("Hidden material");expect(JSON.stringify(visible)).not.toContain("Hidden content");expect(JSON.stringify(visible)).not.toContain("private/document");
    const preview=await json(route("/context-previews"),{versionId:baseline.id,repositoryWorkspaceId:workspaceId,role:"developer"},"viewer");
    expect(preview.manifest.blockers.some((blocker:any)=>blocker.code==="MANDATORY_CONTEXT_DENIED")).toBe(true);
    expect(JSON.stringify(preview)).not.toContain("Hidden material");expect(JSON.stringify(preview)).not.toContain("Hidden content");expect(JSON.stringify(preview)).not.toContain("private/document");
  });

  it("keeps Local Board identity only when the current runner explicitly allows local-trusted mode",async()=>{
    const versions=await db.select().from(projectWorkspaceProfileVersions).where(eq(projectWorkspaceProfileVersions.companyId,companyId));const baseline=versions.find(candidate=>candidate.version===2)!;
    const [item]=await db.insert(agentTasks).values({companyId,projectId,title:"Local trusted acceptance",type:"Feature Development",workflowDefinitionId:task.workflowDefinitionId}).returning();
    const preview=await json(route("/context-previews"),{versionId:baseline.id,repositoryWorkspaceId:workspaceId,taskId:item.id},"local");
    const run=await json(`/agent-tasks/${item.id}/runs`,{workspaceProfileVersionId:baseline.id,repositoryWorkspaceId:workspaceId,contextPreviewId:preview.id,contextPreviewHash:preview.hash},"local");
    await waitRun(run.id,"needs_review");
    await json(`/agent-task-runs/${run.id}/approve`,{},"local");
    const done=await waitRun(run.id,"completed");expect(done.execution.admissionMode).toBe("local_trusted");expect(done.steps[0].evidence.command.exitCode).toBe(0);
    const artifactIndex=done.steps[0].evidence.artifacts.findIndex((artifact:any)=>artifact.name==="result.txt");expect(artifactIndex).toBeGreaterThanOrEqual(0);
    const artifactPath=`/agent-task-runs/${run.id}/steps/${done.steps[0].id}/artifacts/${artifactIndex}`;
    const download=await request(artifactPath,undefined,"viewer");expect(download.status).toBe(200);expect(await download.text()).toBe("verified");
    await json(route("/workspace-revocations"),{versionId:baseline.id,reason:"Revoke access to recorded execution artifacts"},"reviewer");
    expect((await request(artifactPath,undefined,"viewer")).status).toBe(403);
  },40000);

});
