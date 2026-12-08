import { describe, expect, it } from "vitest";
import { getBmadAgentState } from "./bmad-agent";
describe("BMAD integration state", () => {
  it("does not infer a BMAD role from an agent named BA", () => {
    const agent = { name: "BA", role: "general" as const, adapterType: "deepseek_harness" };
    expect(getBmadAgentState(agent)).toMatchObject({ status: "unassigned", persona: null });
  });
  it("identifies the saved analyst persona for DSH", () => {
    expect(getBmadAgentState({ role: "analyst", adapterType: "deepseek_harness" })).toMatchObject({ status: "configured", persona: { name: "Mary", id: "analyst" } });
  });
  it("does not claim runtime integration for other adapters", () => {
    expect(getBmadAgentState({ role: "dev", adapterType: "codex_local" })).toMatchObject({ status: "unsupported", persona: { id: "dev" } });
  });
});
