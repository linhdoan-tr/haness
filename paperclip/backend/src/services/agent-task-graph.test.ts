import { describe, expect, it } from "vitest";
import { MemorySaver, Command } from "@langchain/langgraph";
import { workflowGraphSchema } from "@paperclipai/shared";
import { assertExecutionCompletion, buildExecutionGraph, expandSubflows } from "./agent-task-graph.js";

const graph = (nodes: Array<{ id: string; type: string }>, edges: Array<[string,string]>) => workflowGraphSchema.parse({nodes: nodes.map(n => ({...n,name:n.id})),edges:edges.map(([from,to],i)=>({id:String(i),from,to}))});
describe("durable agent task workflow", () => {
  it("waits at approval and resumes downstream without re-running completed work", async () => {
    const calls: string[] = [];
    const compiled = buildExecutionGraph(graph([{id:"ba",type:"agent"},{id:"approve",type:"approval"},{id:"dev",type:"agent"}],[["ba","approve"],["approve","dev"]]), async node => { calls.push(node.id); return { text: node.id }; }, new MemorySaver());
    const config = {configurable:{thread_id:"approval-test"}};
    const first = await compiled.invoke({},config);
    expect(calls).toEqual(["ba"]);
    expect((first as Record<string,unknown>).__interrupt__).toHaveLength(1);
    await compiled.invoke(new Command({resume:{approved:true}}), config);
    expect(calls).toEqual(["ba","dev"]);
  });
  it("joins branches only after all required branches complete", async () => {
    const calls: string[] = [];
    const compiled = buildExecutionGraph(graph([{id:"start",type:"start"},{id:"a",type:"agent"},{id:"b",type:"agent"},{id:"b2",type:"agent"},{id:"join",type:"join"},{id:"qa",type:"agent"}],[["start","a"],["start","b"],["b","b2"],["a","join"],["b2","join"],["join","qa"]]), async node => { calls.push(node.id); return {text:node.id}; },new MemorySaver());
    await compiled.invoke({}, {configurable:{thread_id:"join-test"}});
    expect(calls.filter(id=>id==="qa")).toHaveLength(1);
    expect(calls.indexOf("qa")).toBeGreaterThan(calls.indexOf("b2"));
  });
  it("re-invokes the node with the answers until it stops asking, then continues", async () => {
    const calls:string[]=[];
    // Models the round-aware runner contract: a node that asked questions returns the SAME
    // questions on re-entry (so resume hits the interrupt) until answers arrive, then produces
    // its final result. The gate marks the round answered; the graph re-invokes to continue.
    const store:{asked?:boolean;answered?:boolean}={};
    const gate=async (_node:unknown,kind:string,decision?:unknown)=>{ if(kind==="questions"&&decision) store.answered=true; };
    const compiled=buildExecutionGraph(graph([{id:"ba",type:"agent"},{id:"dev",type:"agent"}],[["ba","dev"]]),async node=>{
      calls.push(node.id);
      if(node.id!=="ba") return {text:"done"};
      if(store.answered) return {text:"resolved with the answer"};
      store.asked=true;
      return {text:"analysis",questions:["Which timezone?"]};
    },new MemorySaver(),gate as never);
    const config={configurable:{thread_id:"questions-test"}};
    const first=await compiled.invoke({},config);
    expect(calls).toEqual(["ba"]);
    expect((first as Record<string,unknown>).__interrupt__).toHaveLength(1);
    const result=await compiled.invoke(new Command({resume:{answers:["Asia/Bangkok"]}}),config);
    // ba re-runs with answers (so it is NOT done at the first answer), then dev runs.
    expect(calls).toEqual(["ba","ba","ba","dev"]);
    expect(result.transcript.join("\n")).toContain("resolved with the answer");
  });
  it("loops a failed verification back to the dev node, then continues", async () => {
    const calls:string[]=[]; let vRounds=0;
    const compiled=buildExecutionGraph(graph([{id:"dev",type:"agent"},{id:"review",type:"verification"},{id:"done",type:"agent"}],[["dev","review"],["review","done"]]), async node=>{
      calls.push(node.id);
      if(node.id==="review"){vRounds++;return vRounds===1?{text:"NEEDS WORK",gateFail:{feedback:"fix X",issues:["X"]}}:{text:"LGTM"};}
      return {text:node.id};
    }, new MemorySaver());
    await compiled.invoke({},{configurable:{thread_id:"review-loop"}});
    // review fails once → work goes back to dev → dev re-runs → review passes → done.
    expect(calls).toEqual(["dev","review","dev","review","done"]);
  });
  it("sends work back to the node the reviewer chose (LLM route), not just the direct predecessor", async () => {
    const calls:string[]=[]; let n=0;
    const compiled=buildExecutionGraph(graph([{id:"dev1",type:"agent"},{id:"dev2",type:"agent"},{id:"review",type:"verification"},{id:"done",type:"agent"}],[["dev1","dev2"],["dev2","review"],["review","done"]]), async node=>{
      calls.push(node.id);
      if(node.id==="review"){n++;return n===1?{text:"fix dev1",gateFail:{feedback:"dev1 is wrong",route:"dev1"}}:{text:"ok"};}
      return {text:node.id};
    }, new MemorySaver());
    await compiled.invoke({},{configurable:{thread_id:"route-loop"}});
    // The direct predecessor is dev2, but the reviewer routed to dev1 → the whole dev1→dev2→review path reruns.
    expect(calls).toEqual(["dev1","dev2","review","dev1","dev2","review","done"]);
  });
  it("escalates to a human when review keeps failing past the budget", async () => {
    const prev=process.env.PAPERCLIP_AGENT_TASK_REVIEW_ROUNDS; process.env.PAPERCLIP_AGENT_TASK_REVIEW_ROUNDS="1";
    try {
      const mk=()=>buildExecutionGraph(graph([{id:"dev",type:"agent"},{id:"review",type:"verification"},{id:"done",type:"agent"}],[["dev","review"],["review","done"]]), async node=>(node.id==="review"?{text:"NO",gateFail:{feedback:"still wrong"}}:{text:node.id}), new MemorySaver());
      // Approve path: after the budget is spent, a human gate interrupts; approving continues.
      const g=mk(); const okCfg={configurable:{thread_id:"review-escalate-ok"}};
      const first=await g.invoke({},okCfg);
      expect((first as Record<string,unknown>).__interrupt__).toHaveLength(1);
      await g.invoke(new Command({resume:{approved:true}}),okCfg); // human approves → proceeds, no throw
      // Reject path throws HUMAN_REJECTED.
      const rg=mk(); const rejCfg={configurable:{thread_id:"review-escalate-rej"}};
      await rg.invoke({},rejCfg);
      await expect(rg.invoke(new Command({resume:{approved:false}}),rejCfg)).rejects.toThrow("HUMAN_REJECTED");
    } finally { if(prev===undefined) delete process.env.PAPERCLIP_AGENT_TASK_REVIEW_ROUNDS; else process.env.PAPERCLIP_AGENT_TASK_REVIEW_ROUNDS=prev; }
  });
});

describe("workflow execution contracts",()=>{
  it("rejects invalid condition choices rather than choosing the first branch",async()=>{
    const schema=workflowGraphSchema.parse({nodes:[{id:"condition",name:"Decision",type:"condition"},{id:"yes",name:"Yes",type:"end"},{id:"no",name:"No",type:"end"}],edges:[{id:"1",from:"condition",to:"yes",label:"yes"},{id:"2",from:"condition",to:"no",label:"no"}]});
    await expect(buildExecutionGraph(schema,async()=>({text:"not a valid choice",choice:"unknown"}),new MemorySaver()).invoke({},{configurable:{thread_id:"invalid-condition"}})).rejects.toThrow("CONDITION_INVALID_CHOICE");
  });
  it("does not run commands before a human decision",async()=>{
    let ran=false;
    const schema=graph([{id:"command",type:"command"}],[]);
    const execution=buildExecutionGraph(schema,async()=>{ran=true;return {text:"exit 0"};},new MemorySaver());
    const config={configurable:{thread_id:"command-gate"}};
    await execution.invoke({},config);expect(ran).toBe(false);
    await execution.invoke(new Command({resume:{approved:true}}),config);expect(ran).toBe(true);
  });
  it("propagates failed execution and prevents downstream QA/deployment",async()=>{
    const calls:string[]=[];
    const execution=buildExecutionGraph(graph([{id:"dev",type:"agent"},{id:"deploy",type:"agent"}],[["dev","deploy"]]),async node=>{calls.push(node.id);throw new Error("BUILD_FAILED");},new MemorySaver());
    await expect(execution.invoke({},{configurable:{thread_id:"failed-build"}})).rejects.toThrow("BUILD_FAILED");
    expect(calls).toEqual(["dev"]);
  });
  it("expands nested workflows into isolated node identities",async()=>{
    const subflow=workflowGraphSchema.parse({nodes:[{id:"child",name:"Child",type:"subflow",subflowId:"11111111-1111-4111-8111-111111111111"}],edges:[]});
    const expanded=await expandSubflows(subflow,async()=>graph([{id:"dev",type:"agent"},{id:"qa",type:"agent"}],[["dev","qa"]]));
    expect(expanded.nodes.map(node=>node.id)).toEqual(["child/dev","child/qa"]);
    expect(expanded.edges[0]).toMatchObject({from:"child/dev",to:"child/qa"});
  });
  it("rejects recursive subflows",async()=>{
    const subflow=workflowGraphSchema.parse({nodes:[{id:"child",name:"Child",type:"subflow",subflowId:"11111111-1111-4111-8111-111111111111"}],edges:[]});
    await expect(expandSubflows(subflow,async()=>subflow)).rejects.toThrow("SUBFLOW_CYCLE_OR_DEPTH");
  });
});

describe("workflow completion evidence",()=>{
  it("does not report success when a join or downstream step was never reached",()=>{
    const workflow=graph([{id:"dev",type:"agent"},{id:"join",type:"join"},{id:"deploy",type:"agent"}],[["dev","join"],["join","deploy"]]);
    expect(()=>assertExecutionCompletion(workflow,[{nodeId:"dev",status:"completed"},{nodeId:"join",status:"pending"},{nodeId:"deploy",status:"pending"}])).toThrow("WORKFLOW_INCOMPLETE");
  });
  it("allows an unselected conditional branch to be marked skipped",()=>{
    const workflow=workflowGraphSchema.parse({nodes:[{id:"choice",name:"Choose",type:"condition"},{id:"yes",name:"Yes",type:"end"},{id:"no",name:"No",type:"end"}],edges:[{id:"1",from:"choice",to:"yes",label:"yes"},{id:"2",from:"choice",to:"no",label:"no"}]});
    expect(assertExecutionCompletion(workflow,[{nodeId:"choice",status:"completed",output:"yes"},{nodeId:"yes",status:"completed"},{nodeId:"no",status:"pending"}])).toEqual(["no"]);
  });
  it("runs nested Start/End nodes in place and continues into the parent successor",async()=>{
    const parent=workflowGraphSchema.parse({nodes:[{id:"before",name:"Before",type:"agent"},{id:"child",name:"Child",type:"subflow",subflowId:"11111111-1111-4111-8111-111111111111"},{id:"after",name:"After",type:"agent"}],edges:[{id:"1",from:"before",to:"child"},{id:"2",from:"child",to:"after"}]});
    const expanded=await expandSubflows(parent,async()=>graph([{id:"start",type:"start"},{id:"work",type:"agent"},{id:"end",type:"end"}],[["start","work"],["work","end"]]));
    const calls:string[]=[];
    await buildExecutionGraph(expanded,async(node)=>{calls.push(node.id);return {text:node.id};},new MemorySaver()).invoke({},{configurable:{thread_id:"nested-start-end"}});
    expect(calls).toEqual(["before","child/start","child/work","child/end","after"]);
  });
});
