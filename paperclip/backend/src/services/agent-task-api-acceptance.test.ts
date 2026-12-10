// API acceptance uses an isolated database and controlled commands; no model requests.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDb, companies, projects, projectWorkspaces, workflowDefinitions, agentTaskRuns, agentTaskRunSteps, type Db } from "@paperclipai/db";
import { workflowGraphSchema } from "@paperclipai/shared";
import { startTestPostgresDatabase } from "@paperclipai/db/test-postgres-admin";
import { closeTaskExecutions, executeAgentTaskRun } from "./agent-task-runtime.js";
import { agentTaskRoutes } from "../routes/agent-tasks.js";
import { createAgentTaskOrchestrator } from "./agent-task-orchestrator.js";
import { createStorageService } from "../storage/service.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import { git } from "./agent-task-workspace.js";

describe.runIf(!!process.env.PAPERCLIP_TEST_POSTGRES_ADMIN_URL)("agent task API execution acceptance",()=>{
  let db:Db,server:Server,base:string,companyId:string,projectId:string;
  let isolated:Awaited<ReturnType<typeof startTestPostgresDatabase>>;
  let integrationCalls=0;
  let scheduler:ReturnType<typeof createAgentTaskOrchestrator>;
  beforeAll(async()=>{
    vi.stubEnv("PAPERCLIP_AGENT_TASK_RAG","0");vi.stubEnv("PAPERCLIP_AGENT_TASK_AUTO_RUN","1");
    isolated=await startTestPostgresDatabase(process.env.PAPERCLIP_TEST_POSTGRES_ADMIN_URL!);
    db=createDb(isolated.connectionString);
    const temporary=await mkdtemp(path.join(os.tmpdir(),"paperclip-api-execution-"));
    vi.stubEnv("PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT",path.join(temporary,"runs"));
    const repository=path.join(temporary,"repository");await mkdir(repository);
    await git(repository,["init"]);await writeFile(path.join(repository,"README.md"),"Controlled acceptance repository\n");await git(repository,["add","README.md"]);await git(repository,["-c","user.name=Acceptance","-c","user.email=test@paperclip.local","commit","-m","initial"]);
    const [company]=await db.insert(companies).values({name:"Execution acceptance",issuePrefix:"EXEC"}).returning();companyId=company.id;
    const [project]=await db.insert(projects).values({companyId,name:"Execution acceptance"}).returning();projectId=project.id;
    await db.insert(projectWorkspaces).values({companyId,projectId,name:"Git source",cwd:repository,isPrimary:true});
    const storage=createStorageService(createLocalDiskStorageProvider(path.join(temporary,"storage")));
    const deps={checkpointUrl:isolated.connectionString,storage};
    const app=express();app.use(express.json());
    app.post("/integration-acceptance",(req,res)=>{integrationCalls++;res.json({accepted:true,idempotencyKey:req.headers["idempotency-key"]});});
    // Authentication belongs to the product. This fixture supplies explicit actors
    // only on its ephemeral loopback listener and disposable database.
    app.use((req,_res,next)=>{(req as unknown as {actor:unknown}).actor=req.headers["x-test-actor"]==="agent"?{type:"agent",agentId:"22222222-2222-4222-8222-222222222222",companyId}:req.headers["x-test-actor"]==="foreign"?{type:"board",source:"session",companyIds:[]}:{type:"board",source:"local_implicit",userId:null};next();});
    app.use("/api",agentTaskRoutes(db,deps));
    app.use((error:any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??500).json({error:error.message}));
    server=app.listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));
    base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api`;
    scheduler=createAgentTaskOrchestrator(db,deps);scheduler.start();
  },90_000);
  afterAll(async()=>{scheduler?.stop();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));if(isolated){await closeTaskExecutions(isolated.connectionString);await isolated.cleanup();}vi.unstubAllEnvs();},30_000);
  async function saveEvidence(name:string,value:unknown) {
    const output=process.env.PAPERCLIP_EXECUTION_EVIDENCE_DIR;
    if(!output)return;
    await mkdir(output,{recursive:true});await writeFile(path.join(output,`${name}.json`),JSON.stringify(value,null,2));
  }
  async function request(route:string,body?:unknown,actor?:string){return fetch(base+route,{method:body===undefined?"GET":"POST",headers:{"content-type":"application/json",...(actor?{"x-test-actor":actor}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});}
  async function json(route:string,body?:unknown){const response=await request(route,body);const value=await response.json();expect(response.ok,JSON.stringify(value)).toBe(true);return value;}
  async function wait(runId:string,predicate:(run:any)=>boolean){let result:any;await vi.waitFor(async()=>{result=await json(`/agent-task-runs/${runId}`);expect(result.status,result.error).not.toBe("failed");expect(predicate(result),JSON.stringify({status:result.status,steps:result.steps.map((s:any)=>({name:s.nodeName,status:s.status,review:s.evidence?.review}))})).toBe(true);},{timeout:20000,interval:20});return result;}
  async function workflow(name:string,nodes:unknown[],edges:string[][]){const [row]=await db.insert(workflowDefinitions).values({companyId,name,taskType:"Feature Development",graph:workflowGraphSchema.parse({nodes,edges:edges.map(([from,to],index)=>({id:String(index),from,to}))})}).returning();return row;}
  async function task(name:string,workflowId:string){return json(`/companies/${companyId}/agent-tasks`,{title:name,type:"Feature Development",projectId,workflowDefinitionId:workflowId});}

  it("admits one concurrent run, resumes approvals, executes commands and downloads verified artifacts",async()=>{
    const wf=await workflow("Approval and evidence",[{id:"approval",name:"Approve work",type:"approval"},{id:"command",name:"Write artifact",type:"command",command:`node -e "require('fs').writeFileSync('result.txt','verified artifact');console.log('tests passed')"`,timeout:1},{id:"end",name:"Complete",type:"end"}],[["approval","command"],["command","end"]]);
    const item=await task("Verify admission and evidence",wf.id);
    const attempts=await Promise.all([request(`/agent-tasks/${item.id}/runs`,{}),request(`/agent-tasks/${item.id}/runs`,{})]);
    expect(attempts.map(r=>r.status).sort()).toEqual([201,400]);
    const run=await attempts.find(r=>r.status===201)!.json();
    const waitingRun=await wait(run.id,r=>r.status==="needs_review");
    await saveEvidence("waiting-approval",waitingRun);
    expect((await request(`/agent-task-runs/${run.id}/approve`,{},"agent")).status).toBe(403);
    expect((await request(`/agent-task-runs/${run.id}`,undefined,"foreign")).status).toBe(404);
    await json(`/agent-task-runs/${run.id}/approve`,{});
    await wait(run.id,r=>r.status==="needs_review"&&r.steps.some((s:any)=>s.nodeType==="command"&&s.status==="waiting"));
    await json(`/agent-task-runs/${run.id}/approve`,{});
    const completed=await wait(run.id,r=>r.status==="completed");
    const step=completed.steps.find((s:any)=>s.nodeType==="command");
    expect(step.evidence.command.exitCode).toBe(0);expect(step.evidence.command.stdout).toContain("tests passed");expect(step.evidence.changes.diff).toContain("+verified artifact");
    const response=await request(`/agent-task-runs/${run.id}/steps/${step.id}/artifacts/0`);expect(response.status).toBe(200);const body=await response.text();expect(body).toBe("verified artifact");expect(createHash("sha256").update(body).digest("hex")).toBe(step.evidence.artifacts[0].sha256);
    expect(completed.execution.checkpoint.durable).toBe(true);
    expect(completed.execution.events.some((event:any)=>event.kind==="completed")).toBe(true);
    await saveEvidence("completed-execution",completed);
  },40_000);

  it("turns approved proposals into workflow-bound tasks that the event scheduler starts",async()=>{
    const child=await workflow("Child implementation",[{id:"write",name:"Write child output",type:"command",command:`node -e "require('fs').writeFileSync('child.txt','child executed')"`,timeout:1}],[]);
    const proposals=[{key:"implementation",title:"Implement child",priority:"medium",objective:"Write child output",scope:"",exclude:"",expect:"",criteria:"child.txt exists",dependsOn:[]}];
    const encoded=Buffer.from('```paperclip:tasks\n'+JSON.stringify(proposals)+'\n```').toString("base64");
    const parent=await workflow("Plan children",[{id:"plan",name:"Prepare proposal",type:"command",command:`node -e "console.log(Buffer.from('${encoded}','base64').toString())"`,timeout:1},{id:"approve",name:"Review plan",type:"approval"},{id:"end",name:"Complete",type:"end"}],[["plan","approve"],["approve","end"]]);
    const item=await task("Verify approved child scheduling",parent.id);const run=await json(`/agent-tasks/${item.id}/runs`,{});
    await wait(run.id,r=>r.status==="needs_review");await json(`/agent-task-runs/${run.id}/approve`,{});
    await wait(run.id,r=>r.status==="needs_review"&&r.steps.some((s:any)=>s.nodeType==="approval"&&s.status==="waiting"));
    const missing=await request(`/agent-task-runs/${run.id}/approve`,{});expect(missing.status).toBe(400);
    await json(`/agent-task-runs/${run.id}/approve`,{workflowDefinitionId:child.id});
    const done=await wait(run.id,r=>r.status==="completed");const childId=done.steps.flatMap((s:any)=>s.spawnedTasks??[])[0].id;
    expect((await json(`/agent-tasks/${childId}`)).workflowDefinitionId).toBe(child.id);
    let childRun:any;await vi.waitFor(async()=>{const runs=await json(`/agent-tasks/${childId}/runs`);expect(runs.length).toBe(1);childRun=runs[0];},{timeout:20000,interval:20});
    await wait(childRun.id,r=>r.status==="needs_review");await json(`/agent-task-runs/${childRun.id}/approve`,{});
    const childDone=await wait(childRun.id,r=>r.status==="completed");expect(childDone.steps[0].evidence.command.exitCode).toBe(0);
    await saveEvidence("parent-plan",done);await saveEvidence("child-execution",childDone);
  },60_000);
  it("persists blocking questions and resumes after answers without replaying the command",async()=>{
    const encoded=Buffer.from('Analysis complete\n```paperclip:questions\n["Which timezone?"]\n```').toString("base64");
    const wf=await workflow("Clarification checkpoint",[{id:"clarify",name:"Clarify",type:"command",command:`node -e "console.log(Buffer.from('${encoded}','base64').toString())"`,timeout:1},{id:"end",name:"Continue",type:"end"}],[["clarify","end"]]);
    const item=await task("Answer blocking questions",wf.id);const run=await json(`/agent-tasks/${item.id}/runs`,{});
    await wait(run.id,r=>r.status==="needs_review");await json(`/agent-task-runs/${run.id}/approve`,{});
    const blocked=await wait(run.id,r=>r.status==="needs_review"&&r.steps.some((step:any)=>step.evidence?.review?.kind==="questions"));
    const step=blocked.steps.find((step:any)=>step.evidence?.review?.kind==="questions");
    expect((await request(`/agent-task-runs/${run.id}/resume`,{stepId:step.id,answers:[]})).status).toBe(400);
    await json(`/agent-task-runs/${run.id}/resume`,{stepId:step.id,answers:["Asia/Bangkok"]});
    const done=await wait(run.id,r=>r.status==="completed");
    expect(done.steps.find((value:any)=>value.id===step.id).evidence.attempts).toBe(1);
    expect(done.steps.find((value:any)=>value.id===step.id).evidence.review.answers).toEqual(["Asia/Bangkok"]);
  },40_000);

  it("escalates an actual command failure without allowing downstream deployment",async()=>{
    const wf=await workflow("Fail closed",[{id:"test",name:"Failing test",type:"command",command:`node -e "console.error('intentional failure');process.exit(9)"`,timeout:1},{id:"deploy",name:"Must not deploy",type:"command",command:`node -e "console.log('should not run')"`}],[["test","deploy"]]);
    const item=await task("Stop on failed test",wf.id);const run=await json(`/agent-tasks/${item.id}/runs`,{});
    await wait(run.id,r=>r.status==="needs_review");await json(`/agent-task-runs/${run.id}/approve`,{});
    let done:any;await vi.waitFor(async()=>{done=await json(`/agent-task-runs/${run.id}`);expect(done.status).toBe("needs_review");expect(done.steps.find((step:any)=>step.nodeId==="test").evidence?.review?.kind).toBe("approval");},{timeout:20000,interval:20});
    expect(done.steps.find((step:any)=>step.nodeId==="test").evidence.command.exitCode).toBe(9);
    expect(done.steps.find((step:any)=>step.nodeId==="deploy").status).toBe("pending");
    expect((await request(`/agent-task-runs/${run.id}/approve`,{})).status).toBe(400);
    await json(`/agent-task-runs/${run.id}/reject`,{});
  },40_000);

  it("respects company pauses before admitting automatic or manual work",async()=>{
    const wf=await workflow("Paused company",[{id:"test",name:"Test",type:"command",command:"echo test"}],[]);
    const item=await task("Do not run paused work",wf.id);
    await db.update(companies).set({status:"paused"}).where(eq(companies.id,companyId));
    try {const response=await request(`/agent-tasks/${item.id}/runs`,{});expect(response.status).toBe(400);}
    finally {await db.update(companies).set({status:"active"}).where(eq(companies.id,companyId));}
  });

  it("executes an approved HTTP integration and records its real response",async()=>{
    const wf=await workflow("HTTP integration",[{id:"request",name:"Call integration",type:"integration",integration:{url:base.replace(/\/api$/,"")+"/integration-acceptance",method:"POST"},timeout:1}],[]);
    const item=await task("Verify integration request",wf.id);const run=await json(`/agent-tasks/${item.id}/runs`,{});
    await wait(run.id,r=>r.status==="needs_review");expect(integrationCalls).toBe(0);
    await json(`/agent-task-runs/${run.id}/approve`,{});
    const done=await wait(run.id,r=>r.status==="completed");expect(integrationCalls).toBe(1);
    expect(done.steps[0].evidence.command.exitCode).toBe(0);
    expect(JSON.parse(done.steps[0].evidence.command.stdout)).toMatchObject({accepted:true,idempotencyKey:`${run.id}:${done.steps[0].id}`});
  },40_000);

  it("keeps failed verification at review and allows a corrected run after rejection",async()=>{
    const wf=await workflow("Verification failure",[{id:"verify",name:"Verification",type:"verification",runtime:"Direct DeepSeek"}],[]);
    const item=await task("Revise failed verification",wf.id);
    const [run]=await db.insert(agentTaskRuns).values({companyId,taskId:item.id,workflowDefinitionId:wf.id,status:"queued",execution:{version:1,graph:wf.graph,task:{title:item.title,type:item.type,spec:item.spec,projectId,repo:null,branch:null},checkpoint:{mode:"postgres",durable:true},events:[]}}).returning();
    await db.insert(agentTaskRunSteps).values({companyId,runId:run.id,nodeId:"verify",nodeName:"Verification",nodeType:"verification",stepOrder:0,status:"pending"});
    await executeAgentTaskRun(db,companyId,run.id,{checkpointUrl:isolated.connectionString,context:async()=>"",invoke:async()=>({content:"Acceptance criterion not met"}),parseQuestions:()=>null,parseVerification:()=>({pass:false,score:0,feedback:"Acceptance criterion not met",issues:["Missing behavior"]}),propose:async()=>{},unblock:async()=>{throw new Error("Failed verification must not unblock dependencies");}});
    const failed=await json(`/agent-task-runs/${run.id}`);
    expect(failed.status).toBe("needs_review");expect(failed.steps[0].verification.pass).toBe(false);
    expect((await request(`/agent-task-runs/${run.id}/approve`,{})).status).toBe(400);
    await json(`/agent-task-runs/${run.id}/reject`,{});
    expect(failed.steps[0].verification.pass).toBe(false);
    await db.update(workflowDefinitions).set({graph:workflowGraphSchema.parse({nodes:[{id:"revised",name:"Revised work",type:"command",command:"echo revised"}],edges:[]})}).where(eq(workflowDefinitions.id,wf.id));
    const retry=await json(`/agent-tasks/${item.id}/runs`,{});
    expect(retry.id).not.toBe(run.id);
    await wait(retry.id,value=>value.status==="needs_review");
    await json(`/agent-task-runs/${retry.id}/reject`,{});
    expect((await json(`/agent-task-runs/${run.id}`)).execution.graph.nodes[0].type).toBe("verification");
    expect((await request(`/agent-task-runs/${run.id}/approve`,{})).status).toBe(400);
  });

});

