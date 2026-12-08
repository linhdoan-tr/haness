import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { importWorkflowsSchema, workflowImportBundleSchema } from "./workflow-import.js";
const pack = JSON.parse(readFileSync(new URL("../../../frontend/public/workflow-templates/sdlc/all-workflows.json", import.meta.url), "utf8"));
const sample = () => structuredClone({ ...pack, workflows: [pack.workflows[0]] });
describe("portable workflow import", () => {
  it("validates every shipped workflow and real command/acceptance gates", () => {
    const parsed = workflowImportBundleSchema.parse(pack);
    expect(parsed.workflows).toHaveLength(12);
    for (const workflow of parsed.workflows) {
      expect(workflow.graph.nodes.some(node => node.type === "command" && node.command.startsWith("node .paperclip-workflow/"))).toBe(true);
      expect(workflow.graph.nodes.some(node => node.type === "verification")).toBe(true);
      expect(workflow.graph.nodes.filter(node => node.type === "approval").length).toBeGreaterThan(1);
    }
  });
  it("keeps individual import files in sync with the combined pack", () => {
    for (const workflow of pack.workflows) {
      const file = JSON.parse(readFileSync(new URL(`../../../frontend/public/workflow-templates/sdlc/${workflow.key}.json`, import.meta.url), "utf8"));
      expect(workflowImportBundleSchema.parse(file).workflows).toEqual(workflowImportBundleSchema.parse({ ...pack, workflows: [workflow] }).workflows);
    }
  });
  it("rejects unsupported versions, duplicated keys and injected company IDs", () => {
    expect(workflowImportBundleSchema.safeParse({ ...pack, version: 2 }).success).toBe(false);
    expect(workflowImportBundleSchema.safeParse({ ...pack, companyId: "other" }).success).toBe(false);
    expect(workflowImportBundleSchema.safeParse({ ...pack, workflows: [pack.workflows[0], pack.workflows[0]] }).success).toBe(false);
  });
  it("rejects broken references, cycles and unreachable nodes", () => {
    const bad = sample(); bad.workflows[0].graph.edges[0].to = "missing";
    expect(workflowImportBundleSchema.safeParse(bad).success).toBe(false);
    const cycle = sample(); cycle.workflows[0].graph.edges.push({ id: "cycle", from: "n3", to: "n2", label: "" });
    expect(workflowImportBundleSchema.safeParse(cycle).success).toBe(false);
    const disconnected = sample(); disconnected.workflows[0].graph.nodes.push({ ...disconnected.workflows[0].graph.nodes[1], id: "orphan" });
    expect(workflowImportBundleSchema.safeParse(disconnected).success).toBe(false);
  });
  it("rejects foreign agent identities and non-executable runtime labels", () => {
    const foreign = sample(); foreign.workflows[0].graph.nodes[1].agentId = "d9428888-122b-41e1-b85c-61cd3cbb3210";
    expect(workflowImportBundleSchema.safeParse(foreign).success).toBe(false);
    const unsupported = sample(); unsupported.workflows[0].graph.nodes[1].runtime = "Kiro";
    expect(workflowImportBundleSchema.safeParse(unsupported).success).toBe(false);
  });
  it("rejects ambiguous conditions and company-specific subflows", () => {
    const bad = sample(); const graph = bad.workflows[0].graph;
    graph.nodes[1].type = "condition";
    expect(workflowImportBundleSchema.safeParse(bad).success).toBe(false);
    const subflow = sample(); subflow.workflows[0].graph.nodes[1].type = "subflow";
    expect(workflowImportBundleSchema.safeParse(subflow).success).toBe(false);
  });
  it("validates role binding IDs and refuses empty imports", () => {
    expect(importWorkflowsSchema.safeParse({ bundle: sample(), bindings: { BA: "bad" } }).success).toBe(false);
    expect(workflowImportBundleSchema.safeParse({ ...pack, workflows: [] }).success).toBe(false);
    expect(importWorkflowsSchema.parse({ bundle: sample() }).bindings).toEqual({});
  });
});
