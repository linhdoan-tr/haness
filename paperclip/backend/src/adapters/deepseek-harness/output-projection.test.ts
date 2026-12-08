import {describe,expect,it} from "vitest";
import {createDshOutputCollector} from "./output-projection.js";
describe("DeepSeek Harness committed output projection",()=>{
  it("records actual tool calls/results and final text while discarding reasoning",()=>{
    const collector=createDshOutputCollector();
    const events=[{type:"session",cwd:"workspace"},{type:"thinking",text:"private model reasoning"},{type:"tool_call",callId:"1",tool:"terminal",input:{command:"pnpm test"}},{type:"tool_result",callId:"1",status:"completed",result:"14 tests passed"},{type:"status",phase:"step_end",usage:{inputTokens:10,outputTokens:5}},{type:"final",text:"Implementation verified"}];
    const stream=events.map(event=>JSON.stringify(event)).join("\n");
    collector.write(stream.slice(0,75));collector.write(stream.slice(75));
    const result=collector.finish();
    expect(result.content).toBe("Implementation verified");expect(result.promptTokens).toBe(10);expect(result.completionTokens).toBe(5);
    expect(result.toolCalls[0]).toMatchObject({name:"terminal",input:'{"command":"pnpm test"}',output:"14 tests passed"});
    expect(JSON.stringify(result)).not.toContain("private model reasoning");
  });
  it("fails visibly when no committed final event is available",()=>{
    const collector=createDshOutputCollector();collector.write('{"type":"error","message":"provider unavailable"}\n');
    expect(()=>collector.finish()).toThrow("provider unavailable");
  });
  it("omits token totals when usage is incomplete",()=>{
    const collector=createDshOutputCollector();collector.write('{"type":"status","phase":"step_end","usage":{"inputTokens":2,"outputTokens":3}}\n{"type":"status","phase":"step_end"}\n{"type":"final","text":"done"}\n');
    expect(collector.finish().promptTokens).toBeUndefined();
  });
});
