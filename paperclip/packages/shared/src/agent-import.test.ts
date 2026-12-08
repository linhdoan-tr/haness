import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentImportBundleSchema, agentImportHirePayload } from "./agent-import.js";
import { createAgentHireSchema } from "./validators/agent.js";
const load = (file: string) => JSON.parse(readFileSync(new URL(`../../../frontend/public/agent-templates/sdlc/${file}`, import.meta.url), "utf8"));
const pack = load("all-agents.json");
describe("portable DSH agents", () => {
  it("provides all workflow roles and valid ordinary hire payloads", () => {
    const parsed = agentImportBundleSchema.parse(pack);
    expect(parsed.agents).toHaveLength(14);
    const workflows = JSON.parse(readFileSync(new URL("../../../frontend/public/workflow-templates/sdlc/all-workflows.json", import.meta.url), "utf8"));
    const workflowRoles = new Set<string>(workflows.workflows.flatMap((workflow: { graph: { nodes: { role?: string }[] } }) => workflow.graph.nodes.map(node => node.role).filter(Boolean)));
    for (const role of workflowRoles) expect(parsed.agents.some(agent => agent.workflowRole === role), role).toBe(true);
    for (const entry of parsed.agents) {
      const payload = createAgentHireSchema.parse(agentImportHirePayload(entry));
      expect(payload.adapterType).toBe("deepseek_harness");
      expect(payload.instructionsBundle?.files["AGENTS.md"]).toBe(entry.instructions);
      expect(payload.runtimeConfig).toMatchObject({ heartbeat: { enabled: false } });
      expect(payload.adapterConfig).not.toHaveProperty("promptTemplate");
    }
  });
  it("keeps the nine-role pack and individual files consistent", () => {
    expect(agentImportBundleSchema.parse(load("workflow-role-agents.json")).agents).toHaveLength(9);
    for (const entry of pack.agents) expect(agentImportBundleSchema.parse(load(`${entry.key}.json`)).agents).toEqual(agentImportBundleSchema.parse({ ...pack, agents: [entry] }).agents);
  });
  it("rejects credentials, executable host config, foreign IDs and other adapters", () => {
    const sample = () => structuredClone({ ...pack, agents: [pack.agents[0]] });
    const secret = sample(); secret.agents[0].adapterConfig.gatewayApiKey = "secret";
    expect(agentImportBundleSchema.safeParse(secret).success).toBe(false);
    const command = sample(); command.agents[0].adapterConfig.command = "arbitrary";
    expect(agentImportBundleSchema.safeParse(command).success).toBe(false);
    const foreign = sample(); foreign.agents[0].companyId = "other";
    expect(agentImportBundleSchema.safeParse(foreign).success).toBe(false);
    const other = sample(); other.agents[0].adapterType = "process";
    expect(agentImportBundleSchema.safeParse(other).success).toBe(false);
  });
  it("rejects duplicates and preserves typed deployment overrides without secrets", () => {
    expect(agentImportBundleSchema.safeParse({ ...pack, agents: [pack.agents[0], pack.agents[0]] }).success).toBe(false);
    const entry = agentImportBundleSchema.parse(pack).agents[0]!;
    const payload = agentImportHirePayload(entry, { model: "test-model", gatewayBaseUrl: "http://gateway/v1", reportsTo: "d9428888-122b-41e1-b85c-61cd3cbb3210" });
    expect(payload.adapterConfig.model).toBe("test-model");
    expect(payload.metadata.agentImport.workflowRole).toBe("BA");
    expect(payload.permissions.canCreateAgents).toBe(false);
    expect(payload).not.toHaveProperty("setupId");
  });
});
