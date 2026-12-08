import { describe, expect, it } from "vitest";
import { suggestWorkflowAgentBinding } from "./workflow-agent-binding";
const agent = { id: "agent", adapterType: "deepseek_harness", status: "idle" as const, metadata: { agentImport: { workflowRole: "BA" } } };
describe("workflow role binding suggestions", () => {
  it("uses an explicit imported role marker instead of names or generic roles", () => {
    expect(suggestWorkflowAgentBinding("BA", [agent])).toBe("agent");
    expect(suggestWorkflowAgentBinding("DEV", [agent])).toBe("");
    expect(suggestWorkflowAgentBinding("BA", [{ ...agent, metadata: {} }])).toBe("");
  });
  it("does not guess when several agents match or an agent is unavailable", () => {
    expect(suggestWorkflowAgentBinding("BA", [agent, { ...agent, id: "another" }])).toBe("");
    expect(suggestWorkflowAgentBinding("BA", [{ ...agent, status: "pending_approval" }])).toBe("");
    expect(suggestWorkflowAgentBinding("BA", [{ ...agent, status: "error" }])).toBe("");
    expect(suggestWorkflowAgentBinding("BA", [{ ...agent, adapterType: "process" }])).toBe("");
  });
});
