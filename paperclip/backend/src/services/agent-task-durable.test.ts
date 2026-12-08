import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { Command } from "@langchain/langgraph";
import { workflowGraphSchema } from "@paperclipai/shared";
import { buildExecutionGraph } from "./agent-task-graph.js";

describe.runIf(!!process.env.DATABASE_URL)("PostgreSQL checkpoint recovery",()=>{
  it("resumes a persisted approval with a new checkpointer and graph instance",async()=>{
    const threadId=`acceptance-${randomUUID()}`;
    const firstSaver=PostgresSaver.fromConnString(process.env.DATABASE_URL!);
    const secondSaver=PostgresSaver.fromConnString(process.env.DATABASE_URL!);
    try {
      await firstSaver.setup();
      const graph=workflowGraphSchema.parse({nodes:[{id:"ba",name:"BA",type:"agent"},{id:"approve",name:"Approve",type:"approval"},{id:"dev",name:"DEV",type:"agent"}],edges:[{id:"1",from:"ba",to:"approve"},{id:"2",from:"approve",to:"dev"}]});
      const calls:string[]=[];
      const runner=async(node:{id:string})=>{calls.push(node.id);return {text:node.id};};
      const config={configurable:{thread_id:threadId}};
      await buildExecutionGraph(graph,runner,firstSaver).invoke({},config);
      expect(calls).toEqual(["ba"]);
      await firstSaver.end();
      const resumed=buildExecutionGraph(structuredClone(graph),runner,secondSaver);
      const state=await resumed.getState(config);
      expect(state.tasks.some(task=>task.interrupts?.length)).toBe(true);
      await resumed.invoke(new Command({resume:{approved:true}}),config);
      expect(calls).toEqual(["ba","dev"]);
    } finally { await secondSaver.deleteThread(threadId); await Promise.allSettled([firstSaver.end(),secondSaver.end()]); }
  },15_000);
});
