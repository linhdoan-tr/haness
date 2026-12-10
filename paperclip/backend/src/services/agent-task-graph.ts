import { Annotation, Command, END, START, StateGraph, interrupt, type MemorySaver } from "@langchain/langgraph";
import type { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type { WorkflowGraph, WorkflowNode } from "@paperclipai/shared";

const State = Annotation.Root({
  transcript: Annotation<string[]>({reducer:(a,b)=>a.concat(b),default:()=>[]}),
  choices: Annotation<Record<string,string>>({reducer:(a,b)=>({...a,...b}),default:()=>({})}),
  // Additive handoff channel: structured artifacts a step emits, carried verbatim to later
  // steps alongside (and surviving any summarisation of) the prose transcript.
  artifacts: Annotation<Record<string,string>>({reducer:(a,b)=>({...a,...b}),default:()=>({})}),
  // Fix↔review loop: how many times each quality-gate node has already sent the work back.
  reviewRounds: Annotation<Record<string,number>>({reducer:(a,b)=>({...a,...b}),default:()=>({})}),
});
export interface ReviewFeedback { feedback?: string; issues?: string[]; route?: string }
/** `gateFail` present ⇒ a quality gate (review/QA/verification) rejected the work this round. */
export interface NodeResult { text: string; questions?: string[]; choice?: string; artifacts?: Record<string,string>; gateFail?: ReviewFeedback }
export interface GateDecision { approved?: boolean; answers?: string[]; confirmRecovery?: boolean }
export type GateHook = (node: WorkflowNode, kind: "approval"|"questions"|"command"|"review_retry", decision?: GateDecision, questions?: string[], review?: ReviewFeedback & { predecessorIds?: string[] }) => Promise<void>;

/** Default max automatic fix↔review rounds before a gate escalates to a human. */
function reviewRoundsCap(): number {
  const n = Number(process.env.PAPERCLIP_AGENT_TASK_REVIEW_ROUNDS);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.trunc(n), 10) : 3;
}
/** Nodes that evaluate the dev's work and may reject it (looping the work back to a dev node). */
function isQualityGate(node: WorkflowNode): boolean {
  return node.type==="verification"||node.type==="command"||node.type==="integration";
}
export const REVIEW_RETRY="__review_retry__", REVIEW_PASS="__review_pass__";

/** Interrupts live outside provider try/catch. On resume LangGraph re-enters the
 * node; the owning runner must return persisted results rather than replay tools. */
export function buildExecutionGraph(graph: WorkflowGraph, run: (node: WorkflowNode, prior: string[], artifacts: Record<string,string>)=>Promise<NodeResult>, checkpointer: MemorySaver|PostgresSaver, gate?: GateHook) {
  const builder = new StateGraph(State);
  const key=(id:string)=>`node_${Buffer.from(id).toString("hex")}`;
  const byId=new Map(graph.nodes.map(node=>[node.id,node]));
  if(byId.size!==graph.nodes.length) throw new Error("WORKFLOW_DUPLICATE_NODE");
  for(const edge of graph.edges) if(!byId.has(edge.from)||!byId.has(edge.to)) throw new Error("WORKFLOW_INVALID_EDGE");
  const incoming=(id:string)=>graph.edges.filter(edge=>edge.to===id).map(edge=>edge.from);
  const addEdge=(from:string|string[],to:string)=>(builder as any).addEdge(from,to);
  // Fix↔review loop wiring: which dev node(s) a gate sends work back to, and which gates can loop.
  const devPredsOf=(node:WorkflowNode):string[]=>{
    if(node.reviewsNodeId&&byId.has(node.reviewsNodeId)) return [node.reviewsNodeId];
    return incoming(node.id).filter(id=>{const t=byId.get(id)?.type;return t==="agent"||t==="command";});
  };
  const feedsJoin=(id:string)=>graph.edges.some(edge=>edge.from===id&&byId.get(edge.to)?.type==="join");
  // Is there a directed path from -> to (so a loop-back target can flow forward back to the gate)?
  const canReach=(from:string,to:string):boolean=>{const seen=new Set<string>();const stack=[from];while(stack.length){const cur=stack.pop()!;if(cur===to)return true;if(seen.has(cur))continue;seen.add(cur);for(const e of graph.edges)if(e.from===cur)stack.push(e.to);}return false;};
  // A gate can loop when it does not fan into a join and some dev node can route back to it.
  const loopableGates=new Set(graph.nodes.filter(node=>isQualityGate(node)&&!feedsJoin(node.id)&&graph.nodes.some(n=>n.id!==node.id&&(n.type==="agent"||n.type==="command")&&canReach(n.id,node.id))).map(node=>node.id));
  // Resolve where a failed gate sends the work: the reviewer's chosen `route` (matched by node id/name/role,
  // validated to exist and to have a forward path back to the gate) wins; else the configured/inferred dev predecessor.
  const matchRoute=(gate:WorkflowNode,route?:string):string|undefined=>{
    if(!route) return undefined;
    const r=route.trim().toLowerCase();
    return graph.nodes.find(n=>n.id!==gate.id&&(n.id.toLowerCase()===r||n.name.trim().toLowerCase()===r||(n.role||"").trim().toLowerCase()===r)&&canReach(n.id,gate.id))?.id;
  };
  const resolveRetryTarget=(gate:WorkflowNode,route?:string):string|undefined=>matchRoute(gate,route)??devPredsOf(gate).find(id=>canReach(id,gate.id))??devPredsOf(gate)[0];
  for(const node of graph.nodes) {
    (builder as any).addNode(key(node.id),async(state:typeof State.State)=>{
      if(node.type==="approval"||node.type==="command"||node.type==="integration") {
        const kind=node.type==="approval"?"approval":"command";
        await gate?.(node,kind);
        const decision=interrupt({nodeId:node.id,kind,command:node.command||node.integration?.url||"",message:node.name}) as GateDecision;
        if(!decision?.approved) throw new Error("HUMAN_REJECTED");
        await gate?.(node,kind,decision);
        if(node.type==="approval") return {transcript:[`Human approved: ${node.name}`]};
      }
      let result=await run(node,state.transcript,state.artifacts);
      // Clarification loop: each round the node emits questions, we interrupt for answers,
      // then re-invoke the node — the runner replays persisted rounds and re-runs the agent
      // with the answers, so answering continues the work instead of ending the run. The loop
      // ends when the node returns no more questions (the runner caps the rounds).
      while(result.questions?.length) {
        await gate?.(node,"questions",undefined,result.questions);
        const decision=interrupt({nodeId:node.id,kind:"questions",questions:result.questions}) as GateDecision;
        if(!decision?.answers||decision.answers.length!==result.questions.length||decision.answers.some(answer=>!answer.trim())) throw new Error("ANSWERS_REQUIRED");
        await gate?.(node,"questions",decision,result.questions);
        result=await run(node,state.transcript,state.artifacts);
      }
      const text=result.text;
      const base={transcript:text?[`### ${node.name}\n${text}`]:[],artifacts:result.artifacts&&Object.keys(result.artifacts).length?result.artifacts:{}};
      // Quality gate (review/QA/verification): decide pass / loop-back-to-dev / human-escalate.
      if(isQualityGate(node)) {
        const round=state.reviewRounds[node.id]??0;
        if(result.gateFail) {
          const budget=node.reviewRounds??reviewRoundsCap();
          const retryTarget=resolveRetryTarget(node,result.gateFail.route);
          if(loopableGates.has(node.id)&&round<budget&&retryTarget) {
            // Send the work back to the node the reviewer chose (or the configured/inferred dev node)
            // with the gate's feedback; that node re-runs and the gate re-checks — a real agent round.
            await gate?.(node,"review_retry",undefined,undefined,{...result.gateFail,predecessorIds:[retryTarget]});
            return {...base,choices:{[node.id]:`${REVIEW_RETRY}:${retryTarget}`},reviewRounds:{[node.id]:round+1}};
          }
          // Out of rounds (or nothing to loop back to): a human decides.
          await gate?.(node,"approval");
          const decision=interrupt({nodeId:node.id,kind:"approval",message:`${node.name}: review did not pass — a human decision is needed`}) as GateDecision;
          if(!decision?.approved) throw new Error("HUMAN_REJECTED");
          await gate?.(node,"approval",decision);
          return {...base,choices:{[node.id]:REVIEW_PASS},reviewRounds:{[node.id]:round}};
        }
        // Passed. If the node requires human sign-off, ask even on pass.
        if(node.humanReview) {
          await gate?.(node,"approval");
          const decision=interrupt({nodeId:node.id,kind:"approval",message:`${node.name}: human review required`}) as GateDecision;
          if(!decision?.approved) throw new Error("HUMAN_REJECTED");
          await gate?.(node,"approval",decision);
        }
        return {...base,choices:{[node.id]:REVIEW_PASS},reviewRounds:{[node.id]:round}};
      }
      return {...base,choices:result.choice?{[node.id]:result.choice}:{}};
    });
  }
  const starts=graph.nodes.filter(node=>node.type==="start");
  const entries=starts.length?starts:graph.nodes.filter(node=>!incoming(node.id).length);
  if(!entries.length) throw new Error("WORKFLOW_NO_ENTRY");
  for(const node of entries) addEdge(START,key(node.id));
  for(const node of graph.nodes) {
    const outs=graph.edges.filter(edge=>edge.from===node.id);
    if(node.type==="end"||!outs.length) { addEdge(key(node.id),END); continue; }
    if(node.type==="condition") {
      if(outs.some(edge=>!edge.label)||new Set(outs.map(edge=>edge.label)).size!==outs.length) throw new Error("CONDITION_LABELS_REQUIRED");
      (builder as any).addConditionalEdges(key(node.id),(state:typeof State.State)=>{
        const choice=state.choices[node.id];
        if(!outs.some(edge=>edge.label===choice)) throw new Error("CONDITION_INVALID_CHOICE");
        return choice;
      },Object.fromEntries(outs.map(edge=>[edge.label,key(edge.to)])));
    } else if(loopableGates.has(node.id)) {
      // Gate routing: on a failed round send the work back to the node the reviewer chose (any node,
      // resolved+validated at run time); otherwise go forward along the normal edges.
      const forwardKeys=outs.map(edge=>key(edge.to));
      const targets=[...new Set([...forwardKeys,...graph.nodes.map(other=>key(other.id))])];
      (builder as any).addConditionalEdges(key(node.id),(state:typeof State.State)=>{
        const choice=state.choices[node.id]??"";
        if(choice.startsWith(REVIEW_RETRY)) { const target=choice.slice(REVIEW_RETRY.length+1); return target&&byId.has(target)?[key(target)]:forwardKeys; }
        return forwardKeys;
      }, Object.fromEntries(targets.map(k=>[k,k])));
    } else for(const edge of outs) if(byId.get(edge.to)?.type!=="join") addEdge(key(node.id),key(edge.to));
  }
  for(const node of graph.nodes.filter(node=>node.type==="join")) {
    const sources=incoming(node.id);
    if(!sources.length) throw new Error("JOIN_REQUIRES_INPUTS");
    addEdge(sources.map(key),key(node.id));
  }
  return builder.compile({checkpointer});
}
export { Command };

export async function expandSubflows(graph: WorkflowGraph, load:(id:string)=>Promise<WorkflowGraph>, ancestors:string[]=[]):Promise<WorkflowGraph> {
  let result=structuredClone(graph);
  for(const node of graph.nodes.filter(node=>node.type==="subflow")) {
    if(!node.subflowId) throw new Error(`SUBFLOW_NOT_CONFIGURED: ${node.name}`);
    if(ancestors.includes(node.subflowId)||ancestors.length>=8) throw new Error("SUBFLOW_CYCLE_OR_DEPTH");
    const child=await expandSubflows(await load(node.subflowId),load,[...ancestors,node.subflowId]);
    const prefix=(id:string)=>`${node.id}/${id}`;
    const entries=child.nodes.filter(n=>!child.edges.some(e=>e.to===n.id));
    const exits=child.nodes.filter(n=>!child.edges.some(e=>e.from===n.id));
    if(!entries.length||!exits.length) throw new Error("SUBFLOW_EMPTY_OR_CYCLIC");
    const before=result.edges.filter(e=>e.to===node.id),after=result.edges.filter(e=>e.from===node.id);
    result={nodes:[...result.nodes.filter(n=>n.id!==node.id),...child.nodes.map(n=>({...n,type:n.type==="start"||n.type==="end"?"parallel" as const:n.type,id:prefix(n.id),name:`${node.name} / ${n.name}`}))],edges:[
      ...result.edges.filter(e=>e.from!==node.id&&e.to!==node.id),...child.edges.map(e=>({...e,id:prefix(e.id),from:prefix(e.from),to:prefix(e.to)})),
      ...before.flatMap(e=>entries.map(n=>({...e,id:`${e.id}/${n.id}`,to:prefix(n.id)}))),...after.flatMap(e=>exits.map(n=>({...e,id:`${e.id}/${n.id}`,from:prefix(n.id)}))),
    ]};
    if(result.nodes.length>200) throw new Error("EXPANDED_WORKFLOW_TOO_LARGE");
  }
  return result;
}

/** A graph must not report success while an activated dependency is unresolved. */
export function assertExecutionCompletion(graph:WorkflowGraph,steps:Array<{nodeId:string;status:string;output?:string|null}>) {
  const byId=new Map(steps.map(step=>[step.nodeId,step]));
  for(const node of graph.nodes) {
    const step=byId.get(node.id);
    if(step?.status!=="completed"||node.type==="end")continue;
    const active=graph.edges.filter(edge=>edge.from===node.id&&(node.type!=="condition"||edge.label===step.output?.trim()));
    for(const edge of active) if(byId.get(edge.to)?.status!=="completed")throw new Error(`WORKFLOW_INCOMPLETE: ${node.name} has an unresolved dependency at ${edge.to}`);
  }
  return steps.filter(step=>step.status==="pending").map(step=>step.nodeId);
}
