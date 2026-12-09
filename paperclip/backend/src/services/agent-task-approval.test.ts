import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { emptyAgentTaskSpec, workflowGraphSchema } from "@paperclipai/shared";
import { agentTaskExecutor } from "./agent-task-executor.js";
const mocks=vi.hoisted(()=>({create:vi.fn(),read:vi.fn(),persist:vi.fn(),execute:vi.fn()}));
vi.mock("./agent-tasks.js",()=>({agentTaskService:()=>({create:mocks.create,read:mocks.read,unblockDependents:vi.fn()})}));
vi.mock("./activity-log.js",()=>({persistActivity:mocks.persist,publishActivity:vi.fn()}));
vi.mock("./agent-task-runtime.js",()=>({executeAgentTaskRun:mocks.execute,executionEvent:vi.fn(),taskCheckpointer:vi.fn()}));
vi.mock("./agent-task-signals.js",()=>({requestAgentTaskScheduling:vi.fn()}));
vi.mock("./issues.js",()=>({issueService:()=>({})}));
vi.mock("./rag/service.js",()=>({knowledgeService:()=>({})}));
const company="company",runId="run",workflowId="11111111-1111-4111-8111-111111111111";
const task={id:"task",title:"Plan",type:"Feature",companyId:company,projectId:"project",repo:null,branch:null,spec:emptyAgentTaskSpec()};
const actor={type:"board" as const,userId:"human",source:"local_implicit" as const};
function store(proposed=true) {
  const run={id:runId,companyId:company,taskId:task.id,status:"needs_review",error:null as string|null,execution:null};
  const steps=[{id:"step",runId,nodeId:"gate",status:"waiting",verification:null,evidence:{review:{kind:"approval"}},spawnedTasks:null,proposedTasks:proposed?[{key:"dev",title:"Implement",priority:"medium",objective:"Build",scope:"",exclude:"",expect:"",criteria:"",dependsOn:[]}]:[]}];
  const updates:Array<{table:string;value:any}>=[];
  const db:any={transaction:async(fn:any)=>fn(db),select:()=>{let table="";const query:any={from:(value:any)=>{table=getTableName(value);return query;},where:()=>query,orderBy:()=>query,for:()=>query,then:(resolve:any)=>Promise.resolve(table==="agent_task_runs"?[run]:table==="agent_task_run_steps"?steps:table==="workflow_definitions"?[{id:workflowId,status:"published",graph:workflowGraphSchema.parse({nodes:[{id:"dev",name:"DEV",type:"agent"}],edges:[]})}]:[]).then(resolve)};return query;},update:(table:any)=>({set:(value:any)=>({where:()=>{updates.push({table:getTableName(table),value});if(getTableName(table)==="agent_task_runs")Object.assign(run,value);return Promise.resolve();}})})};
  return {db:db as Db,run,steps,updates};
}
beforeEach(()=>{vi.clearAllMocks();mocks.persist.mockResolvedValue({publication:null});mocks.read.mockResolvedValue(task);mocks.create.mockImplementation(async(_company,input)=>({id:"child",...input}));});
describe("governed workflow continuation",()=>{
  it("requires a company workflow before creating proposed tasks",async()=>{
    const fixture=store();
    await expect(agentTaskExecutor(fixture.db).approve(company,actor,runId)).rejects.toThrow("Select a valid execution workflow");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("creates executable children with the selected workflow and retains project context",async()=>{
    const fixture=store();
    await agentTaskExecutor(fixture.db).approve(company,actor,runId,{workflowDefinitionId:workflowId});
    expect(mocks.create).toHaveBeenCalledWith(company,actor,expect.objectContaining({projectId:"project",workflowDefinitionId:workflowId}));
    expect(fixture.updates).toContainEqual({table:"agent_tasks",value:expect.objectContaining({status:"ready",spawnedByRunId:runId})});
    expect(fixture.run.status).toBe("queued");
    expect(fixture.updates.some(update=>update.table==="agent_task_runs"&&update.value.status==="completed")).toBe(false);
  });
  it("continues approval gates even when no tasks were proposed",async()=>{
    const fixture=store(false);
    await agentTaskExecutor(fixture.db).approve(company,actor,runId);
    expect(fixture.run.status).toBe("queued");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("keeps the admitted profile repository when creating follow-up tasks", async () => {
    const fixture = store();
    Object.assign(fixture.run, { execution: { task: { ...task, repo: "C:/profile-repository" } } });
    await agentTaskExecutor(fixture.db).approve(company, actor, runId, { workflowDefinitionId: workflowId });
    expect(mocks.create).toHaveBeenCalledWith(company, actor, expect.objectContaining({ projectId: "project", repo: "C:/profile-repository" }));
  });
  it("refuses a workflow from another company",async()=>{
    const fixture=store();
    await expect(agentTaskExecutor(fixture.db).approve(company,actor,runId,{workflowDefinitionId:"foreign"})).rejects.toThrow("Select a valid execution workflow");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("never lets an agent approve its own execution",async()=>{
    await expect(agentTaskExecutor(store().db).approve(company,{type:"agent",agentId:"agent",companyId:company},runId)).rejects.toThrow("Human approval required");
  });
  it("does not turn failed verification into successful completion",async()=>{
    const fixture=store(false);fixture.run.error="VERIFICATION_FAILED";
    await expect(agentTaskExecutor(fixture.db).approve(company,actor,runId)).rejects.toThrow("Failed verification cannot be approved");
    expect(fixture.run.status).toBe("needs_review");
  });
});
