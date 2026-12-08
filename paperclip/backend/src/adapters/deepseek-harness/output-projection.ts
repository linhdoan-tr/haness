import type { AgentTaskStepEvidence } from "@paperclipai/shared";

/** DSH's committed JSON projection. Reasoning events are deliberately discarded. */
export function createDshOutputCollector() {
  let pending="",answer:string|undefined,reportedError:string|undefined;
  const tools:NonNullable<AgentTaskStepEvidence["toolCalls"]>=[];
  const calls=new Map<string,number>();
  let inputTokens=0,outputTokens=0,usageSteps=0,completeUsage=true;
  const parse=(line:string)=>{
    let event:Record<string,unknown>;
    try {event=JSON.parse(line);} catch {return;}
    if(event.type==="final"&&typeof event.text==="string")answer=event.text;
    if(event.type==="error"&&typeof event.message==="string")reportedError=event.message;
    if(event.type==="status"&&event.phase==="step_end") {
      usageSteps++;
      const usage=event.usage as {inputTokens?:number;outputTokens?:number}|undefined;
      if(typeof usage?.inputTokens!=="number"||typeof usage.outputTokens!=="number")completeUsage=false;
      else {inputTokens+=usage.inputTokens;outputTokens+=usage.outputTokens;}
    }
    if(event.type==="tool_call"&&typeof event.tool==="string"&&tools.length<100) {
      const input=typeof event.input==="string"?event.input:JSON.stringify(event.input??{});
      if(typeof event.callId==="string")calls.set(event.callId,tools.length);
      tools.push({name:event.tool,input:input.slice(0,8000),at:new Date().toISOString()});
    }
    if(event.type==="tool_result"&&typeof event.callId==="string") {
      const index=calls.get(event.callId);
      if(index!==undefined) tools[index].output=`${event.status==="error"?"error: ":""}${typeof event.result==="string"?event.result:""}`.slice(0,8000);
    }
  };
  return {
    write(chunk:string) {pending+=chunk;let newline:number;while((newline=pending.indexOf("\n"))>=0){parse(pending.slice(0,newline));pending=pending.slice(newline+1);}if(pending.length>2*1024*1024)throw new Error("DSH_EVENT_TOO_LARGE");},
    finish() {
      if(pending.trim())parse(pending);
      if(answer===undefined)throw new Error(reportedError||"DSH_FINAL_EVENT_MISSING: the runtime did not produce a committed final result");
      return {content:answer,toolCalls:tools,...(usageSteps&&completeUsage?{promptTokens:inputTokens,completionTokens:outputTokens}:{})};
    },
  };
}
