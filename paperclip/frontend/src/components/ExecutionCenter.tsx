import { workspaceHubApi } from "@/api/workspace-hub";
import { WorkspaceContextEvidence } from "./WorkspaceEffectiveContext";
import { useMemo, useState } from "react";
import { ExecutionTrace } from "./ExecutionTrace";
import { useMutation } from "@tanstack/react-query";
import { Activity, ArrowRight, CheckCircle2, Circle, CircleAlert, Clock, FileCode2, GitBranch, Loader2, Monitor, PauseCircle, Play, ShieldCheck, Terminal } from "lucide-react";
import type { AgentTaskRun, AgentTaskRunStep, AgentTaskRunWithSteps } from "@paperclipai/shared";
import { agentTaskRunsApi } from "@/api/agent-task-runs";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";

type WorkflowOption={id:string;name:string};
const date=(value:string|null|undefined)=>value?new Date(value).toLocaleString():"—";
const statusLabel=(status:string)=>status.replace(/_/g," ");
const elapsed=(start:string,end:string|null)=>{
  const seconds=Math.max(0,Math.floor(((end?new Date(end).getTime():Date.now())-new Date(start).getTime())/1000));
  return seconds<60?`${seconds} sec`:`${Math.floor(seconds/60)} min ${seconds%60} sec`;
};
function StateIcon({status}:{status:string}) {
  if(status==="completed") return <CheckCircle2 className="h-4 w-4 text-primary"/>;
  if(status==="running"||status==="queued") return <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none text-primary"/>;
  if(status==="failed") return <CircleAlert className="h-4 w-4 text-destructive"/>;
  if(status==="waiting"||status==="needs_review") return <PauseCircle className="h-4 w-4 text-muted-foreground"/>;
  return <Circle className="h-4 w-4 text-muted-foreground"/>;
}
function EvidenceText({value,empty="No evidence recorded yet."}:{value?:string|null;empty?:string}) {
  return value?<pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed">{value}</pre>:<p className="py-6 text-sm text-muted-foreground">{empty}</p>;
}
export function ExecutionCenter({run,runs,activeRunId,onSelectRun,onRun,starting,runDisabled,workflows,onChanged}:{
  run:AgentTaskRunWithSteps|null;runs:AgentTaskRun[];activeRunId:string|null;onSelectRun:(id:string)=>void;onRun:()=>void;starting:boolean;runDisabled:boolean;workflows:WorkflowOption[];onChanged:()=>Promise<void>;
}) {
  const [reviewReason,setReviewReason]=useState("");
  const review=useMutation({mutationFn:()=>workspaceHubApi.acceptExecution(run!.execution!.task.projectId!,run!.companyId,run!.id,run!.evidenceHash!,reviewReason),onSuccess:()=>onChanged()});
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [workflowId,setWorkflowId]=useState("");
  const [answers,setAnswers]=useState<Record<string,string[]>>({});
  const [tab,setTab]=useState("activity");
  const [view,setView]=useState("trace");
  const steps=run?.steps??[];
  const waiting=run?.status==="needs_review"?steps.filter(step=>step.status==="waiting"):[];
  const proposals=run?.status==="cancelled"?[]:steps.flatMap(step=>step.spawnedTasks?[]:step.proposedTasks??[]);
  const selected=steps.find(step=>step.id===selectedId)??waiting[0]??steps.find(step=>step.status==="running")??steps.find(step=>step.status==="failed")??[...steps].reverse().find(step=>["agent","command","verification","integration"].includes(step.nodeType))??steps[0];
  const children=steps.flatMap(step=>step.spawnedTasks??[]);
  const gateFailed=steps.some(step=>step.verification?.pass===false || (!!step.evidence?.command && step.evidence.command.exitCode!==0));
  const completed=steps.filter(step=>step.status==="completed").length;
  const skipped=steps.filter(step=>step.status==="skipped").length;
  const executing=run?.status==="running"||run?.status==="queued";
  const action=useMutation({mutationFn:async(input:{kind:"approve"|"reject"|"answers"|"recover";step?:AgentTaskRunStep})=>{
    if(!run) return;
    if(input.kind==="approve") return agentTaskRunsApi.approve(run.id,workflowId?{workflowDefinitionId:workflowId}:{});
    if(input.kind==="reject") return agentTaskRunsApi.reject(run.id);
    if(input.step) return agentTaskRunsApi.resume(run.id,{stepId:input.step.id,...(input.kind==="recover"?{confirmRecovery:true}:{answers:answers[input.step.id]??[]})});
  },onSuccess:()=>onChanged()});
  const timeline=useMemo(()=>[...(run?.execution?.events??[])].reverse(),[run?.execution?.events]);
  return <div className="space-y-5 pt-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold">Execution center</h2><p className="mt-1 text-sm text-muted-foreground">Follow the workflow, review decisions and inspect recorded execution evidence.</p></div>
      <div className="flex flex-wrap gap-2">
        {runs.length?<NativeSelect className="w-auto max-w-full" aria-label="Execution history" value={activeRunId??""} onChange={event=>{setSelectedId(null);onSelectRun(event.target.value);}}>{runs.map((item,index)=><option key={item.id} value={item.id}>Run {runs.length-index} · {statusLabel(item.status)} · {date(item.createdAt)}</option>)}</NativeSelect>:null}
        <Button onClick={onRun} disabled={runDisabled||starting||executing}><Play className="mr-2 h-4 w-4"/>{starting?"Starting…":runs.length?"New run":"Start execution"}</Button>
      </div>
    </div>
    {run?.execution?.workspaceContext ? <details className="rounded-xl border border-border p-4"><summary className="cursor-pointer font-semibold">Pinned context snapshot · auth epoch {run.execution.workspaceContext.authEpoch}</summary><div className="pt-4"><WorkspaceContextEvidence preview={run.execution.workspaceContext}/></div></details> : null}
    {run?.status==="completed" && run.execution?.workspaceContext ? <section className="space-y-3 rounded-xl border border-border p-4"><h3 className="font-semibold">Human review</h3>{run.execution.completionReview ? <p className="text-sm text-muted-foreground">Evidence accepted by {run.execution.completionReview.reviewedBy} with reason: {run.execution.completionReview.reason}</p> : <><p className="text-sm text-muted-foreground">A successful run does not automatically complete the task. Another maintainer must review the current evidence.</p><label className="block space-y-1 text-sm">Review comments<Textarea value={reviewReason} maxLength={2000} onChange={event=>setReviewReason(event.target.value)}/></label><Button disabled={!reviewReason.trim()||review.isPending||!run.evidenceHash} onClick={()=>review.mutate()}>Accept evidence and complete task</Button>{review.isError?<p role="alert" className="text-sm text-destructive">{describeError(review.error).body}</p>:null}</>}</section> : null}
    {!run?<div className="rounded-xl border border-dashed border-input p-8"><h3 className="font-medium">Ready to run</h3><p className="mt-2 max-w-prose text-sm text-muted-foreground">Save the task, then link a workflow or assign a single agent, and configure its project Git workspace. Each run preserves its specification, decisions and execution evidence.</p></div>:<>
      <div className="rounded-xl border border-border">
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <StateIcon status={run.status}/><StatusBadge status={run.status}/><span className="font-mono text-xs text-muted-foreground">{run.id}</span>
          {run.execution?.workspaceProfile ? <Badge variant="secondary" title={`Baseline SHA-256: ${run.execution.workspaceProfile.sha256}`}>{run.execution.workspaceProfile.config.name} · v{run.execution.workspaceProfile.version}</Badge> : null}
          {run.startedAt?<span className="flex items-center gap-1 font-mono text-xs text-muted-foreground"><Clock className="h-3 w-3"/>{elapsed(run.startedAt,run.finishedAt)}</span>:null}
          <Badge variant="outline" className="sm:ml-auto">{run.execution?.checkpoint.durable?"Durable checkpoint":run.execution?"Memory checkpoint · restart recovery unavailable":"Legacy run"}</Badge>
        </div>
        {run.execution?.workspaceProfile ? <details className="border-b border-border px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium">Workspace baseline</summary>
          <dl className="mt-3 space-y-2 text-sm">
            <div><dt className="text-xs text-muted-foreground">Execution repository</dt><dd>{run.execution.task.workspaceSource?.name ?? "Not recorded"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Baseline SHA-256</dt><dd className="break-all font-mono text-xs">{run.execution.workspaceProfile.sha256}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Frozen instructions</dt><dd className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{run.execution.workspaceProfile.config.contextInstructions || "No additional instructions."}</dd></div>
          </dl>
        </details> : null}
        <div className="grid grid-cols-2 gap-4 p-4 xl:grid-cols-4">
          <div><p className="text-xs text-muted-foreground">Workflow progress</p><p className="mt-1 font-mono text-lg">{completed}<span className="text-sm text-muted-foreground"> / {steps.length} steps</span></p><progress className="mt-2 h-1.5 w-full accent-primary" aria-label="Completed workflow steps" value={completed+skipped} max={steps.length||1}/>{skipped?<p className="mt-1 text-xs text-muted-foreground">{skipped} unselected steps skipped</p>:null}</div>
          <div><p className="text-xs text-muted-foreground">Human decisions</p><p className="mt-1 font-mono text-lg">{waiting.length}<span className="ml-2 font-sans text-sm text-muted-foreground">waiting</span></p><p className="mt-1 text-xs text-muted-foreground">{proposals.length} proposed tasks to review</p></div>
          <div><p className="flex items-center gap-1 text-xs text-muted-foreground"><Monitor className="h-3 w-3"/>Execution machine</p><p className="mt-2 break-all text-sm">{run.execution?.workspace?.machine||"Not allocated"}</p></div>
          <div><p className="flex items-center gap-1 text-xs text-muted-foreground"><GitBranch className="h-3 w-3"/>Working branch</p><p className="mt-2 break-all font-mono text-xs">{run.execution?.workspace?.branch||"No Git workspace recorded"}</p></div>
        </div>
      </div>
      {run.error?<div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"><strong>Execution needs attention</strong><pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">{run.error}</pre></div>:null}
      {action.isError?<p role="alert" className="text-sm text-destructive">{describeError(action.error,{action:"update the execution"}).body}</p>:null}
      {waiting.length||proposals.length?<section className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-sm">
        <div className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><ShieldCheck className="h-4 w-4"/></span><div><h3 className="font-semibold leading-tight">Human review</h3><p className="text-xs text-muted-foreground">The workflow is paused and waiting for your response.</p></div></div>
        {proposals.length?<div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4"><p className="text-sm font-medium">Review {proposals.length} proposed task{proposals.length>1?"s":""} and choose the workflow that will run them.</p><ul className="space-y-1.5 text-sm">{proposals.map((proposal,index)=><li key={`${proposal.key}-${index}`} className="flex items-start gap-2"><Circle className="mt-1.5 h-1.5 w-1.5 shrink-0 fill-muted-foreground text-muted-foreground"/><span>{proposal.title}{proposal.dependsOn.length?<span className="text-muted-foreground"> · depends on {proposal.dependsOn.join(", ")}</span>:null}</span></li>)}</ul>
          <NativeSelect aria-label="Execution workflow for proposed tasks" value={workflowId} onChange={event=>setWorkflowId(event.target.value)}><option value="">Choose a workflow for child tasks</option>{workflows.map(workflow=><option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}</NativeSelect></div>:null}
        {gateFailed ? <p role="status" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">Quality gate failed. Approval cannot override failed checks. Fix the work and rerun verification. If automatic retries are exhausted, end this run before starting a new one.</p> : null}
        {waiting.map(step=>{
          const kind=step.evidence?.review?.kind;
          const questions=step.evidence?.review?.questions??[];
          const assumptions=step.clarifications?.assumptions??[];
          const rounds=step.evidence?.clarification?.length??0;
          return <div key={step.id} className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={kind==="questions"?"secondary":kind==="recovery"?"destructive":"outline"}>{kind==="questions"?"Answers required":kind==="recovery"?"Recovery authorization":"Approval required"}</Badge>
              <span className="text-sm font-medium">{step.nodeName}</span>
              {rounds>1?<span className="text-xs text-muted-foreground">· clarification round {rounds}</span>:null}
            </div>
            {kind==="questions"?<>
              {assumptions.length?<div className="rounded-md border border-border bg-background p-3 text-xs"><p className="mb-1 font-medium">The agent is assuming:</p><ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">{assumptions.map((assumption,index)=><li key={index}>{assumption}</li>)}</ul></div>:null}
              <div className="space-y-3">{questions.map((question,index)=><div key={index} className="rounded-md border border-border bg-background p-3"><label className="block space-y-2 text-sm"><span className="font-medium">{index+1}. {question}</span><Textarea rows={2} maxLength={4000} placeholder="Type your answer…" value={answers[step.id]?.[index]??""} onChange={event=>setAnswers(current=>{const next=[...(current[step.id]??[])];next[index]=event.target.value;return {...current,[step.id]:next};})}/></label></div>)}</div>
              <div className="flex justify-end"><Button disabled={action.isPending||questions.some((_,index)=>!answers[step.id]?.[index]?.trim())} onClick={()=>action.mutate({kind:"answers",step})}>{action.isPending?"Sending…":"Submit answers & continue"}<ArrowRight className="ml-2 h-4 w-4"/></Button></div>
            </>:kind==="recovery"?<>
              <p className="text-sm text-muted-foreground">The worker stopped during this step. Inspect the retained workspace and side effects before authorizing another attempt.</p>
              <div className="flex justify-end"><Button variant="outline" disabled={action.isPending} onClick={()=>action.mutate({kind:"recover",step})}>Authorize recovery attempt</Button></div>
            </>:<EvidenceText value={run.execution?.graph.nodes.find(node=>node.id===step.nodeId)?.command||run.execution?.graph.nodes.find(node=>node.id===step.nodeId)?.integration?.url} empty="Continue the approved workflow after this checkpoint."/>}
          </div>;
        })}
        {waiting.some(step=>["approval","command"].includes(step.evidence?.review?.kind||""))||proposals.length?<div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4"><Button variant="destructive" disabled={action.isPending||executing} onClick={()=>action.mutate({kind:"reject"})}>Reject execution</Button><Button variant="success" disabled={action.isPending||executing||!!proposals.length&&!workflowId||!!run.error||gateFailed} onClick={()=>action.mutate({kind:"approve"})}>{action.isPending?"Updating…":"Approve & continue"}<ArrowRight className="ml-2 h-4 w-4"/></Button></div>:null}
      </section>:null}
      <Tabs value={view} onValueChange={setView}>
        <TabsList variant="line" className="w-full justify-start border-b border-border pb-2">
          <TabsTrigger value="trace" className="flex-none"><Activity className="mr-1 h-4 w-4"/>Execution trace</TabsTrigger>
          <TabsTrigger value="workflow" className="flex-none"><GitBranch className="mr-1 h-4 w-4"/>Workflow & step evidence</TabsTrigger>
        </TabsList>
        <TabsContent value="trace"><ExecutionTrace key={run.id} run={run} onInspect={id=>{setSelectedId(id);setTab("activity");setView("workflow");}}/></TabsContent>
        <TabsContent value="workflow" className="space-y-5">
      <section className="space-y-3"><div className="flex items-center justify-between"><h3 className="text-sm font-semibold">Live workflow</h3><p className="text-xs text-muted-foreground">Select a step to inspect its evidence</p></div>
        <div className="overflow-x-auto rounded-xl border border-border bg-background p-4"><ExecutionGraph run={run} selectedId={selected?.id} onSelect={setSelectedId}/></div>
      </section>
      {children.length?<section className="rounded-xl border border-border p-4"><h3 className="mb-3 text-sm font-semibold">Approved child tasks <span className="ml-1 font-mono text-muted-foreground">{children.length}</span></h3><div className="flex flex-wrap gap-x-6 gap-y-2">{children.map(child=><Link key={child.id} className="flex items-center gap-2 text-sm underline underline-offset-4" to={`/agent-tasks/${child.id}`}>{child.title}<ArrowRight className="h-3 w-3"/></Link>)}</div></section>:null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <section className="min-w-0 rounded-xl border border-border"><h3 className="border-b border-border p-4 text-sm font-semibold">Execution activity</h3><div className="max-h-96 space-y-4 overflow-y-auto p-4">{timeline.length?timeline.map((event,index)=><div key={`${event.at}-${index}`} className="flex gap-3"><Activity className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"/><div className="min-w-0"><p className="break-words text-sm">{event.message}</p><p className="mt-1 font-mono text-xs text-muted-foreground">{date(event.at)} · {event.kind}</p></div></div>):<p className="text-sm text-muted-foreground">No timeline events were recorded for this run.</p>}</div></section>
        <section className="min-w-0 rounded-xl border border-border p-4">
          {selected?<><div className="mb-4 flex flex-wrap items-center gap-2"><StateIcon status={selected.status}/><h3 className="font-semibold">{selected.nodeName}</h3><StatusBadge status={selected.status}/><span className="ml-auto text-xs text-muted-foreground">{selected.agentName||selected.role||selected.nodeType}</span></div>
          <Tabs value={tab} onValueChange={setTab}><div className="overflow-x-auto"><TabsList variant="line">{["activity","inputs","outputs","changes","verification","artifacts","runtime"].map(value=><TabsTrigger key={value} value={value} className="capitalize">{value}</TabsTrigger>)}</TabsList></div>
            <TabsContent value="activity"><EvidenceText value={selected.evidence?.command?`$ ${selected.evidence.command.value}\n\n${selected.evidence.command.stdout}\n${selected.evidence.command.stderr}\n\nExit code: ${selected.evidence.command.exitCode??"unknown"}`:selected.error} empty="No command or tool-call log recorded. Provider-written output is available under Outputs."/>{selected.evidence?.runtimeEvents?.map((event,index)=><div key={`event-${index}`} className="mt-3 rounded-lg border border-border p-3 text-xs"><p className="font-medium">{event.message}</p><p className="mt-1 font-mono text-muted-foreground">{event.type} · {date(event.at)}</p></div>)}{selected.evidence?.toolCalls?.map((tool,index)=><div key={index} className="mt-3 rounded-lg border border-border p-3 text-sm"><span className="font-medium">{tool.name}</span><p className="font-mono text-xs">{tool.input}</p><p className="text-muted-foreground">{tool.output}</p></div>)}</TabsContent>
            <TabsContent value="inputs"><EvidenceText value={selected.prompt}/></TabsContent>
            <TabsContent value="outputs"><EvidenceText value={selected.output}/>{selected.spawnedTasks?.map(task=><Link key={task.id} className="mt-2 block text-sm underline" to={`/agent-tasks/${task.id}`}>{task.title}</Link>)}</TabsContent>
            <TabsContent value="changes"><EvidenceText value={selected.evidence?.changes?.diff} empty="No file diff recorded."/></TabsContent>
            <TabsContent value="verification"><div className="space-y-3 py-3">{selected.evidence?.command?<p className="flex items-center gap-2 text-sm"><Terminal className="h-4 w-4"/>Actual command exit code: <strong>{selected.evidence.command.exitCode??"unknown"}</strong></p>:null}{selected.verification?<><p className="text-sm font-medium">Reviewer verdict: {selected.verification.pass?"Passed":"Failed"}{selected.verification.score!==null?` · ${selected.verification.score}/100`:""}</p><EvidenceText value={[selected.verification.feedback,...selected.verification.issues].join("\n")}/></>:<p className="text-sm text-muted-foreground">No structured reviewer verdict recorded. Command results and model judgments are shown separately.</p>}</div></TabsContent>
            <TabsContent value="artifacts"><div className="space-y-2 py-3">{selected.evidence?.artifacts?.length?selected.evidence.artifacts.map((artifact,index)=><div key={artifact.path} className="flex gap-2 rounded-lg border border-border p-3"><FileCode2 className="h-4 w-4 shrink-0"/><div className="min-w-0"><p className="break-all text-sm font-medium">{artifact.objectKey?<a className="underline underline-offset-4" href={`/api/agent-task-runs/${run.id}/steps/${selected.id}/artifacts/${index}`}>{artifact.name}</a>:artifact.name}</p><p className="mt-1 break-all font-mono text-xs text-muted-foreground">SHA-256 {artifact.sha256}</p><p className="mt-1 text-xs text-muted-foreground">{artifact.byteSize} bytes · {date(artifact.capturedAt)}</p></div></div>):<p className="text-sm text-muted-foreground">No versioned file artifacts recorded.</p>}</div></TabsContent>
            <TabsContent value="runtime"><dl className="grid gap-3 py-3 text-sm">{[["Machine",selected.evidence?.machine],["Workspace",selected.evidence?.cwd],["Runtime",selected.evidence?.runtime],["Model",selected.model],["Started",date(selected.startedAt)],["Finished",date(selected.finishedAt)],["Commit",selected.evidence?.changes?.head],["Attempts",String(selected.evidence?.attempts??0)],["Input tokens",selected.promptTokens!=null?String(selected.promptTokens):"Not recorded"],["Output tokens",selected.completionTokens!=null?String(selected.completionTokens):"Not recorded"],["Workspace snapshot storage",run.execution?.workspace?.bundleStorage??"Not recorded"]].map(([name,value])=><div key={name}><dt className="text-xs text-muted-foreground">{name}</dt><dd className="mt-1 break-all font-mono text-xs">{value||"Not recorded"}</dd></div>)}</dl>{selected.issueId?<Link className="text-sm underline" to={`/issues/${selected.issueId}`}>Open underlying agent execution</Link>:null}</TabsContent>
          </Tabs></>:<p className="text-sm text-muted-foreground">Select a workflow step.</p>}
        </section>
      </div>
        </TabsContent>
      </Tabs>
    </>}
  </div>;
}

function ExecutionGraph({run,selectedId,onSelect}:{run:AgentTaskRunWithSteps;selectedId?:string;onSelect:(id:string)=>void}) {
  const [fit,setFit]=useState(false);
  const layout=useMemo(()=>{
    const nodes=run.steps;const edges=run.execution?.graph.edges??nodes.slice(1).map((node,index)=>({from:nodes[index].nodeId,to:node.nodeId,id:String(index)}));
    const levels=new Map<string,number>();const remaining=new Set(nodes.map(n=>n.nodeId));
    for(let pass=0;pass<nodes.length&&remaining.size;pass++) for(const id of [...remaining]) {const parents=edges.filter(e=>e.to===id).map(e=>e.from);if(parents.every(parent=>levels.has(parent))){levels.set(id,parents.length?Math.max(...parents.map(p=>levels.get(p)!))+1:0);remaining.delete(id);}}
    for(const id of remaining)levels.set(id,0);
    const rows=new Map<number,number>();const positions=new Map<string,{x:number;y:number}>();
    for(const node of nodes){const level=levels.get(node.nodeId)||0;const row=rows.get(level)||0;rows.set(level,row+1);positions.set(node.nodeId,{x:level*240+12,y:row*110+12});}
    return {nodes,edges,positions,width:(Math.max(0,...levels.values())+1)*240,height:Math.max(1,...rows.values())*110};
  },[run.steps,run.execution?.graph.edges]);
  return <><div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted-foreground"><span>Connections show execution dependencies</span><Button size="sm" variant="ghost" aria-pressed={fit} onClick={()=>setFit(!fit)}>{fit?"Actual size":"Fit workflow"}</Button></div><svg className="execution-workflow" viewBox={`0 0 ${layout.width} ${layout.height}`} style={fit?{height:"auto"}:{minWidth:`${layout.width}px`,height:`${layout.height}px`}} role="group" aria-label="Execution workflow graph">
    <defs><marker id={`execution-arrow-${run.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" className="execution-arrow"/></marker></defs>
    {layout.edges.map(edge=>{const from=layout.positions.get(edge.from),to=layout.positions.get(edge.to);if(!from||!to)return null;return <path key={edge.id} d={`M ${from.x+200} ${from.y+40} C ${from.x+220} ${from.y+40}, ${to.x-20} ${to.y+40}, ${to.x} ${to.y+40}`} className="execution-edge" markerEnd={`url(#execution-arrow-${run.id})`}/>;})}
    {layout.nodes.map(node=>{const position=layout.positions.get(node.nodeId)!;return <foreignObject key={node.id} x={position.x} y={position.y} width="200" height="80"><button type="button" onClick={()=>onSelect(node.id)} aria-pressed={selectedId===node.id} className={cn("execution-node",selectedId===node.id&&"execution-node-selected",node.status==="failed"&&"execution-node-failed")}><span className="flex items-center gap-2"><StateIcon status={node.status}/><span className="truncate text-sm font-medium">{node.nodeName}</span></span><span className="mt-2 block truncate text-left text-xs text-muted-foreground">{node.role||node.nodeType} · {statusLabel(node.status)}</span></button></foreignObject>;})}
  </svg></>;
}
