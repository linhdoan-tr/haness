import { persistedGateFailure } from "./agent-task-outcome.js";
import { fingerprintWorkspaceDirectory } from "./project-workspace-fingerprint.js";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { agentTaskRuns, agentTaskRunSteps, agentTasks, type Db } from "@paperclipai/db";
import type { AgentTaskExecution, AgentTaskStepEvidence, WorkflowNode, StepVerification } from "@paperclipai/shared";
import { MemorySaver, interrupt } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { assertExecutionCompletion, buildExecutionGraph, Command, type GateDecision } from "./agent-task-graph.js";
import { compactTranscript, parseHandoffArtifacts, renderHandoffArtifacts, transcriptCompactionOptions } from "./agent-task-context.js";
import { drainDshPool } from "./dsh/pool.js";
import { prepareTaskWorkspace, prepareNodeWorkspace, runWorkspaceCommand, captureNodeChanges, mergeNodeChanges, snapshotWorkspace, collectArtifacts } from "./agent-task-workspace.js";
import type { StorageService } from "../storage/types.js";

const checkpointers=new Map<string,Promise<{saver:MemorySaver|PostgresSaver;mode:"memory"|"postgres"}>>();
const activeExecutions=new Map<string,{url?:string;stop:()=>void;done:Promise<void>}>();
export async function closeTaskExecutions(url?:string) {
  const active=[...activeExecutions.values()].filter(value=>value.url===url);
  active.forEach(value=>value.stop());
  await Promise.all(active.map(value=>value.done));
  await drainDshPool().catch(()=>undefined);
  const key=url||process.env.PAPERCLIP_AGENT_TASK_CHECKPOINT_URL||process.env.DATABASE_URL||"memory";
  const pending=checkpointers.get(key);
  checkpointers.delete(key);
  const checkpoint=await pending?.catch(()=>undefined);
  if(checkpoint?.mode==="postgres") await (checkpoint.saver as PostgresSaver).end();
}
export async function taskCheckpointer(url?:string) {
  const connection=url||process.env.PAPERCLIP_AGENT_TASK_CHECKPOINT_URL||process.env.DATABASE_URL;
  const key=connection||"memory";
  if(!connection&&process.env.PAPERCLIP_AGENT_TASK_ALLOW_VOLATILE!=="1") throw new Error("DURABLE_CHECKPOINT_REQUIRED: configure a PostgreSQL checkpoint connection before running workflows");
  if(!checkpointers.has(key)) checkpointers.set(key,(async()=>{
    if(!connection) return {saver:new MemorySaver(),mode:"memory" as const};
    let saver:PostgresSaver|undefined;
    try {saver=PostgresSaver.fromConnString(connection);await saver.setup();return {saver,mode:"postgres" as const};}
    catch {await saver?.end().catch(()=>undefined);checkpointers.delete(key);throw new Error("CHECKPOINT_UNAVAILABLE: execution stopped; persistence could not be initialized");}
  })());
  return checkpointers.get(key)!;
}
export async function executionEvent(db:Db,companyId:string,runId:string,kind:string,message:string,stepId?:string) {
  const event={at:new Date().toISOString(),kind,message,...(stepId?{stepId}:{})};
  await db.update(agentTaskRuns).set({execution:sql`jsonb_set(${agentTaskRuns.execution}, '{events}', coalesce(${agentTaskRuns.execution}->'events','[]'::jsonb) || ${JSON.stringify([event])}::jsonb)`,updatedAt:new Date()}).where(and(eq(agentTaskRuns.companyId,companyId),eq(agentTaskRuns.id,runId)));
}
export interface ExecutionHooks {
  checkpointUrl?:string;
  storage?:StorageService;
  checkAdmission?:(node?:WorkflowNode)=>Promise<void>;
  context:()=>Promise<string>;
  invoke:(node:WorkflowNode,prior:string[],cwd:string,step:typeof agentTaskRunSteps.$inferSelect,signal:AbortSignal)=>Promise<{content:string;prompt?:string;promptTokens?:number;completionTokens?:number;toolCalls?:AgentTaskStepEvidence["toolCalls"];runtimeEvents?:AgentTaskStepEvidence["runtimeEvents"]}>;
  parseQuestions:(output:string)=>{questions:string[];assumptions:string[]}|null;
  parseVerification:(output:string)=>StepVerification|null;
  propose:(stepId:string,output:string)=>Promise<void>;
  unblock:(taskId:string)=>Promise<unknown>;
}

export async function executeAgentTaskRun(db:Db,companyId:string,runId:string,hooks:ExecutionHooks) {
  const owner=randomUUID();
  const [claim]=await db.update(agentTaskRuns).set({leaseOwner:owner,leaseExpiresAt:sql`now() + interval '60 seconds'`})
    .where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.companyId,companyId),inArray(agentTaskRuns.status,["queued","running"]),or(isNull(agentTaskRuns.leaseExpiresAt),lt(agentTaskRuns.leaseExpiresAt,sql`now()`)))).returning();
  if(!claim) return;
  let leaseLost=false;
  const admissionFailure: {error?: Error} = {};
  const cancellation=new AbortController();
  let signalDone!:()=>void;
  const done=new Promise<void>(resolve=>{signalDone=resolve;});
  activeExecutions.set(runId,{url:hooks.checkpointUrl,stop:()=>{leaseLost=true;cancellation.abort();},done});
  const heartbeat=setInterval(()=>{void db.update(agentTaskRuns).set({leaseExpiresAt:sql`now() + interval '60 seconds'`}).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.leaseOwner,owner))).returning({id:agentTaskRuns.id}).then(rows=>{if(!rows.length){leaseLost=true;cancellation.abort();}
      else if(claim.execution?.workspaceContext) {void hooks.checkAdmission?.().catch(error=>{admissionFailure.error=error instanceof Error?error:new Error(String(error));cancellation.abort();});}}).catch(()=>{leaseLost=true;cancellation.abort();});},15_000);
  heartbeat.unref?.();
  let execution=claim.execution as AgentTaskExecution|null;
  const stepScope=(id:string)=>and(eq(agentTaskRunSteps.id,id),eq(agentTaskRunSteps.companyId,companyId),eq(agentTaskRunSteps.runId,runId),sql`exists (select 1 from ${agentTaskRuns} where ${agentTaskRuns.id} = ${runId} and ${agentTaskRuns.leaseOwner} = ${owner})`);
  let mergeQueue=Promise.resolve();
  const finish=async(status:string,error:string|null)=>{
    if(leaseLost) return;
    await db.update(agentTaskRuns).set({status,error,finishedAt:status==="needs_review"?null:new Date(),updatedAt:new Date()}).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.leaseOwner,owner)));
    await db.update(agentTasks).set({revision:sql`${agentTasks.revision} + 1`,status:status==="completed"?(execution?.workspaceContext?"needs_review":"completed"):status==="needs_review"?"needs_review":"blocked",updatedAt:new Date()}).where(and(eq(agentTasks.id,claim.taskId),eq(agentTasks.companyId,companyId)));
    if(status==="completed"&&!execution?.workspaceContext) await hooks.unblock(claim.taskId);
    const {requestAgentTaskScheduling}=await import("./agent-task-signals.js");requestAgentTaskScheduling(companyId);
  };
  try {
    if(!execution||execution.version!==1) throw new Error("LEGACY_RUN_REQUIRES_NEW_RUN: start a new run to use the versioned execution contract");
    const checkpoint=await taskCheckpointer(hooks.checkpointUrl);
    execution.checkpoint={mode:checkpoint.mode,durable:checkpoint.mode==="postgres"};
    const restored=!!execution.workspace&&execution.workspace.machine!==os.hostname();
    const needsWorkspace=execution.graph.nodes.some(n=>["agent","command","integration","verification"].includes(n.type)&&n.runtime!=="Direct DeepSeek");
    await hooks.checkAdmission?.();
    if(needsWorkspace) execution.workspace=await prepareTaskWorkspace(db,companyId,runId,execution.task,execution.workspace,hooks.storage);
    if(execution.workspaceContext && execution.workspace && !claim.startedAt) {
      const expected=execution.workspaceContext.manifest.repositories[0]?.directoryHash;
      if(expected && await fingerprintWorkspaceDirectory(execution.workspace.cwd)!==expected) throw new Error("CONTEXT_CHANGED: copied source differs from the confirmed content fingerprint");
    }
    await db.update(agentTaskRuns).set({execution,status:"running",startedAt:claim.startedAt??new Date(),finishedAt:null,updatedAt:new Date()}).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.leaseOwner,owner)));
    await executionEvent(db,companyId,runId,claim.status==="running"?"recovery":claim.startedAt?"continued":"started",restored?"Restored workspace from verified portable Git bundle":claim.startedAt?"Resuming durable workflow checkpoint":"Execution started");
    await db.update(agentTasks).set({revision:sql`${agentTasks.revision} + 1`,status:"running",updatedAt:new Date()}).where(and(eq(agentTasks.id,claim.taskId),eq(agentTasks.companyId,companyId)));
    await hooks.checkAdmission?.();
    const enrichment=await hooks.context();
    const graph=buildExecutionGraph(execution.graph,async(node,prior,artifacts)=>{
      if(leaseLost) throw new Error("EXECUTION_LEASE_LOST");
      const [step]=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.nodeId,node.id),eq(agentTaskRunSteps.companyId,companyId)));
      if(!step) throw new Error("EXECUTION_STEP_MISSING");
      if(step.status==="completed") return {text:step.output||"",questions:step.clarifications?.questions,choice:node.type==="condition"?step.output||undefined:undefined,gateFail:persistedGateFailure(step)};
      const answeredRound=step.evidence?.clarification?.at(-1);
      const resumeCommand=!!answeredRound?.answers?.length && (node.type==="command"||node.type==="integration");
      let evidence:AgentTaskStepEvidence={...step.evidence,machine:os.hostname(),runtime:node.type==="command"?"Shell":node.type==="integration"?"Integration":node.runtime||"DeepSeek Harness"};
      // Clarification: when the last round has a recorded output but no answers yet, re-surface
      // its questions from cache (no model call) so resume re-interrupts for the same answers.
      {
        const pending=evidence.clarification?.[evidence.clarification.length-1];
        if(pending&&pending.answers===undefined) return {text:pending.output,questions:pending.questions};
      }
      if(step.status==="running" || step.evidence?.review?.kind==="recovery") {
        if(step.evidence?.review?.decision!=="approved") await db.update(agentTaskRunSteps).set({status:"waiting",evidence:{...evidence,review:{kind:"recovery"}}}).where(stepScope(step.id));
        const decision=interrupt({nodeId:node.id,kind:"recovery",message:"The worker stopped during a side effect. Inspect its retained workspace before authorizing another attempt."}) as GateDecision;
        if(!decision.confirmRecovery) throw new Error("RECOVERY_REQUIRES_CONFIRMATION");
      }
      if(["start","end","parallel","join"].includes(node.type)) {
        await db.update(agentTaskRunSteps).set({status:"completed",startedAt:new Date(),finishedAt:new Date(),output:`${node.type} reached`}).where(stepScope(step.id));
        return {text:""};
      }
      await hooks.checkAdmission?.(node);
      const cwd=execution!.workspace?await prepareNodeWorkspace(execution!.workspace,step.id):"";
      evidence={...evidence,cwd,attempts:(evidence.attempts??0)+(resumeCommand?0:1)};
      await db.update(agentTaskRunSteps).set({status:"running",evidence,startedAt:step.startedAt??new Date()}).where(stepScope(step.id));
      await executionEvent(db,companyId,runId,"step_started",node.name,step.id);
      try {
        let result:{content:string;prompt?:string;promptTokens?:number;completionTokens?:number;toolCalls?:AgentTaskStepEvidence["toolCalls"];runtimeEvents?:AgentTaskStepEvidence["runtimeEvents"]};
        let gateFail:{feedback?:string;issues?:string[];route?:string}|undefined;
        if(resumeCommand && answeredRound) {
          result={content:answeredRound.output+"\nHuman answers:\n"+answeredRound.questions.map((question,index)=>`${question}: ${answeredRound.answers![index]}`).join("\n")};
          gateFail=persistedGateFailure(step);
        } else if(node.type==="command"||node.type==="integration") {
          if(!cwd) throw new Error("COMMAND_WORKSPACE_REQUIRED");
          if(node.type==="integration"&&node.integration) {
            const target=new URL(node.integration.url);if(!["http:","https:"].includes(target.protocol)||target.username||target.password) throw new Error("INTEGRATION_URL_INVALID");
            const start=new Date().toISOString();
            const response=await fetch(target,{method:node.integration.method,redirect:"error",signal:AbortSignal.any([cancellation.signal,AbortSignal.timeout(Math.min(node.timeout||10,60)*60_000)]),headers:{"content-type":"application/json","idempotency-key":`${runId}:${step.id}`},...(node.integration.method==="POST"?{body:JSON.stringify({runId,stepId:step.id,task:execution!.task,prior})}:{})});
            const reader=response.body?.getReader();let output="";
            if(reader) {for(;;){const part=await reader.read();if(part.done)break;output+=new TextDecoder().decode(part.value);if(output.length>128_000){await reader.cancel();output=output.slice(0,128_000);break;}}}
            evidence.command={value:`${node.integration.method} ${target.origin}${target.pathname}`,exitCode:response.ok?0:response.status,stdout:output,stderr:"",startedAt:start,finishedAt:new Date().toISOString()};
          } else {
            if(!node.command.trim()) throw new Error("COMMAND_NOT_CONFIGURED");
            evidence.command=await runWorkspaceCommand(cwd,node.command,Math.min(node.timeout||10,120)*60_000,cancellation.signal);
          }
          await db.update(agentTaskRunSteps).set({evidence}).where(stepScope(step.id));
          result={content:evidence.command.stdout};
          // A non-zero exit is a QA/check failure: hand it back to the dev node (gate loop) with the
          // failing command's output, instead of hard-failing the whole run. The graph decides
          // retry vs human-escalate vs hard-fail (if there is nothing to loop back to).
          if(evidence.command.exitCode!==0) gateFail={feedback:`Command failed: ${evidence.command.value} (exit ${evidence.command.exitCode??"unknown"})`,issues:[(evidence.command.stderr||evidence.command.stdout||"").slice(-2000)].filter(Boolean)};
        } else {
          // Additive context layers (no-ops unless configured/emitted): summarise the shared
          // transcript to fit the budget, then append run enrichment and the authoritative
          // handoff artifacts (both kept verbatim, never summarised).
          const compacted=compactTranscript(prior,transcriptCompactionOptions());
          const handoffBlock=renderHandoffArtifacts(artifacts);
          // Feed back the clarification questions this node asked and the human's answers so
          // the agent continues the work with them (instead of finishing on the question output).
          const clarificationBlock=(evidence.clarification??[]).filter(r=>r.answers?.length).map(r=>`# Clarifications you asked and the human's answers — use them to continue the task\n${r.questions.map((q,i)=>`Q: ${q}\nA: ${r.answers![i]??""}`).join("\n\n")}`).join("\n\n");
          // A reviewer/QA gate sent the work back: feed its feedback so the agent fixes exactly that.
          const rf=evidence.reviewFeedback;
          const reviewBlock=rf?`# Reviewer/QA feedback — a previous attempt did NOT pass; fix these before anything else:\n${rf.feedback??""}${rf.issues?.length?`\nSpecific issues:\n${rf.issues.map(i=>`- ${i}`).join("\n")}`:""}`:"";
          if(rf) evidence={...evidence,reviewFeedback:undefined};
          const priorForInvoke=[...compacted,...(enrichment?[enrichment]:[]),...(handoffBlock?[handoffBlock]:[]),...(clarificationBlock?[clarificationBlock]:[]),...(reviewBlock?[reviewBlock]:[])];
          result=await hooks.invoke(node,priorForInvoke,cwd,step,cancellation.signal);
        }
        if(leaseLost) throw new Error("EXECUTION_LEASE_LOST");
        const verdict=node.type==="verification"?hooks.parseVerification(result.content):null;
        if(node.type==="verification"&&!verdict) {
          // No/invalid verdict block is a protocol error (not a "did not pass"): hard-fail as before.
          await db.update(agentTaskRunSteps).set({output:result.content,evidence}).where(stepScope(step.id));
          throw new Error("VERIFICATION_EVIDENCE_MISSING");
        }
        // A failing verdict hands the work back to the dev node (gate loop) instead of hard-failing.
        // `route` = the step the reviewer chose to send the work back to (resolved by the graph).
        if(node.type==="verification"&&verdict&&!verdict.pass) gateFail={feedback:verdict.feedback,issues:verdict.issues,route:verdict.route};
        const questions=resumeCommand?null:hooks.parseQuestions(result.content);
        // Clarification round: pause for human answers instead of finishing. The node is
        // re-invoked with the Q&A injected once answers arrive (capture/merge runs only on the
        // final round). Bounded by a cap so the agent cannot loop on questions forever.
        const priorRounds=evidence.clarification??[];
        if(questions?.questions.length && node.type!=="condition" && priorRounds.length<5) {
          evidence={...evidence,runtimeEvents:result.runtimeEvents,toolCalls:[...(evidence.toolCalls??[]),...(result.toolCalls??[])],clarification:[...priorRounds,{questions:questions.questions,output:result.content}]};
          await db.update(agentTaskRunSteps).set({status:"waiting",output:null,prompt:result.prompt??step.prompt,clarifications:questions,evidence,usage:{promptTokens:result.promptTokens,completionTokens:result.completionTokens}}).where(stepScope(step.id));
          return {text:result.content,questions:questions.questions};
        }
        await hooks.checkAdmission?.(node);
        if(admissionFailure.error) throw admissionFailure.error;
        if(cwd&&execution!.workspace) {
          const changes=await captureNodeChanges(cwd);evidence.changes=changes;evidence.artifacts=await collectArtifacts(cwd,changes.files,hooks.storage?{storage:hooks.storage,companyId,runId}:undefined);
          // A single merge owner integrates completed branches; conflicts retain both branches.
          mergeQueue=mergeQueue.then(async()=>{
            if(leaseLost) throw new Error("EXECUTION_LEASE_LOST");
            await hooks.checkAdmission?.(node);
            await mergeNodeChanges(execution!.workspace!,cwd);
            execution!.workspace=await snapshotWorkspace(execution!.workspace!,companyId,runId,hooks.storage);
            await db.update(agentTaskRuns).set({execution:sql`jsonb_set(${agentTaskRuns.execution},'{workspace}',${JSON.stringify(execution!.workspace)}::jsonb)`}).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.leaseOwner,owner)));
          });await mergeQueue;
        }
        evidence.runtimeEvents=result.runtimeEvents;
        evidence.toolCalls=[...(evidence.toolCalls??[]),...(result.toolCalls??[]),...(evidence.command?[{name:node.type,input:evidence.command.value,output:`exit ${evidence.command.exitCode}`,at:evidence.command.finishedAt}]:[])];
        await db.update(agentTaskRunSteps).set({status:"completed",output:result.content,prompt:result.prompt??step.prompt,clarifications:questions,verification:verdict,evidence,usage:{promptTokens:result.promptTokens,completionTokens:result.completionTokens},finishedAt:new Date()}).where(stepScope(step.id));
        await hooks.propose(step.id,result.content);
        await executionEvent(db,companyId,runId,"step_completed",node.name,step.id);
        const producedArtifacts=parseHandoffArtifacts(result.content);
        if(node.type==="condition") {
          const labels=execution!.graph.edges.filter(e=>e.from===node.id).map(e=>e.label);
          const choice=labels.find(label=>label.trim()===result.content.trim());if(!choice) throw new Error("CONDITION_INVALID_CHOICE");
          return {text:result.content,choice,artifacts:producedArtifacts};
        }
        return {text:result.content,questions:questions?.questions,artifacts:producedArtifacts,gateFail};
      } catch(error) {
        await db.update(agentTaskRunSteps).set({status:"failed",error:error instanceof Error?error.message:String(error),evidence,finishedAt:new Date()}).where(stepScope(step.id));throw error;
      }
    },checkpoint.saver,async(node,kind,decision,questions,reviewPayload)=>{
      if(leaseLost)throw new Error("EXECUTION_LEASE_LOST");
      const [step]=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.nodeId,node.id)));
      if(!step) throw new Error("GATE_STEP_MISSING");
      if(kind==="review_retry") {
        // A quality gate sent the work back: write its feedback onto each dev node and make the
        // dev node(s) AND this gate runnable again, so the dev re-runs with the feedback and the
        // gate re-checks — a real fix↔review round inside this same run.
        for(const pid of reviewPayload?.predecessorIds??[]) {
          const [dev]=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.companyId,companyId),eq(agentTaskRunSteps.nodeId,pid)));
          if(dev) await db.update(agentTaskRunSteps).set({status:"pending",output:null,finishedAt:null,evidence:{...dev.evidence,reviewFeedback:{feedback:reviewPayload?.feedback,issues:reviewPayload?.issues}}}).where(stepScope(dev.id));
        }
        await db.update(agentTaskRunSteps).set({status:"pending",output:null,finishedAt:null}).where(stepScope(step.id));
        await executionEvent(db,companyId,runId,"auto_fix",`${node.name}: review chưa đạt — trả lại dev để sửa`,step.id);
        return;
      }
      // Re-entering a completed command must not replace its later question gate.
      if(kind==="command"&&step.output!==null) return;
      if(!decision&&step.evidence?.review?.kind===kind&&step.evidence.review.decision==="approved") return;
      const review=step.evidence?.review?.kind===kind?step.evidence.review:{kind};
      // Answering a clarification records the answers on the last round and leaves the step
      // runnable ("waiting") so the node is re-invoked with them — it must NOT complete here
      // (that was the bug that ended the run the moment questions were answered). Approval
      // still completes; command still goes pending.
      const clarification=(kind==="questions"&&decision&&step.evidence?.clarification?.length)
        ? step.evidence.clarification.map((round,index)=>index===step.evidence!.clarification!.length-1?{...round,answers:decision.answers}:round)
        : step.evidence?.clarification;
      await db.update(agentTaskRunSteps).set({status:decision?(kind==="approval"?"completed":kind==="command"?"pending":"waiting"):"waiting",evidence:{...step.evidence,review:{...review,kind,questions,...(decision?{decision:"approved",answers:decision.answers}: {})},...(clarification?{clarification}:{})},...(decision&&kind==="approval"?{finishedAt:new Date(),output:"Human approved workflow continuation"}:{})}).where(stepScope(step.id));
      if(!decision) await executionEvent(db,companyId,runId,"waiting",`${node.name}: ${kind}`,step.id);
    });
    const reviewCap=(()=>{const n=Number(process.env.PAPERCLIP_AGENT_TASK_REVIEW_ROUNDS);return Number.isFinite(n)&&n>=0?Math.min(Math.trunc(n),10):3;})();
    // Headroom for the fix↔review cycle (each round may re-run dev + gate).
    const config={configurable:{thread_id:runId},recursionLimit:Math.max(25,execution.graph.nodes.length*(4+reviewCap))};
    const state=await graph.getState(config);
    const decisions:Record<string,GateDecision>={};
    for(const task of state.tasks??[]) for(const pending of task.interrupts??[]) {
      const payload=pending.value as {nodeId?:string};
      const [step]=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.nodeId,payload.nodeId||"")));
      if(step?.evidence?.review?.decision==="approved") decisions[pending.id!]={approved:true,answers:step.evidence.review.answers,confirmRecovery:step.evidence.review.kind==="recovery"};
    }
    const result=await graph.invoke(Object.keys(decisions).length?new Command({resume:decisions}):state.values&&Object.keys(state.values).length?null:{},config);
    const waiting=(result as Record<string,unknown>).__interrupt__;
    if(Array.isArray(waiting)&&waiting.length) {
      await finish("needs_review",null);
      const waitingSteps=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.status,"waiting")));
      if(waitingSteps.some(s=>s.evidence?.review?.kind==="questions")) await db.update(agentTasks).set({revision:sql`${agentTasks.revision} + 1`,status:"needs_input"}).where(and(eq(agentTasks.id,claim.taskId),eq(agentTasks.companyId,companyId)));
    } else {
      const finalSteps=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.companyId,companyId)));
      const inactive=assertExecutionCompletion(execution.graph,finalSteps);
      if(inactive.length)await db.update(agentTaskRunSteps).set({status:"skipped",output:"Branch not selected by the workflow",finishedAt:new Date()}).where(and(eq(agentTaskRunSteps.runId,runId),inArray(agentTaskRunSteps.nodeId,inactive)));
      await executionEvent(db,companyId,runId,"completed","All executed workflow paths passed");await finish("completed",null);
    }
  } catch(error) {
    const message=admissionFailure.error?.message ?? (error instanceof Error?error.message:String(error));
    if(leaseLost) return;
    await finish("failed",message);
    await executionEvent(db,companyId,runId,"failed",message);
  } finally {
    clearInterval(heartbeat);
    try {await db.update(agentTaskRuns).set({leaseOwner:null,leaseExpiresAt:null}).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.leaseOwner,owner)));}
    finally {activeExecutions.delete(runId);signalDone();}
  }
}
