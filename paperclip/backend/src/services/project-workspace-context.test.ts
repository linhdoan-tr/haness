import { describe, expect, it } from "vitest";
import { projectWorkspaceHubConfigSchema } from "@paperclipai/shared";
import { resolveWorkspaceResources } from "./project-workspace-context.js";

describe("effective workspace context", () => {
  it("treats role defaults as selection, never permission to restricted content", () => {
    const config = projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1", resources: [{id: "private", kind: "instruction", name: "Secret payroll", reference: "private/path", content: "confidential", classification: "restricted", roles: ["developer"], mandatory: true, status: "verified"}]});
    const context = resolveWorkspaceResources(config, "developer", "", new Date());
    expect(context.resources[0].selection).toBe("excluded");
    expect(JSON.stringify(context)).not.toContain("Secret payroll");
    expect(JSON.stringify(context)).not.toContain("confidential");
    expect(JSON.stringify(context)).not.toContain("private/path");
    expect(context.blockers.some(blocker => blocker.code === "MANDATORY_CONTEXT_DENIED")).toBe(true);
  });
  it("does not truncate mandatory instructions when their budget is exceeded", () => {
    const config = projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1", tokenBudget: 500, resources: [{id: "rules", kind: "instruction", name: "Rules", content: "x".repeat(3000), mandatory: true, status: "verified", revision: "r1"}]});
    const context = resolveWorkspaceResources(config, "developer", "Base rules", new Date());
    expect(context.instructions).toContain("x".repeat(3000));
    expect(context.blockers.some(blocker => blocker.code === "CONTEXT_BUDGET_EXCEEDED")).toBe(true);
  });
  it("fails closed for scoped writes and unimplemented mandatory external sources", () => {
    const config = projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1", resources: [{id: "repo", name: "API", kind: "repository", access: "editable", paths: ["src"]}, {id: "jira", name: "Requirements", kind: "source", reference: "jira:project", mandatory: true, status: "verified", revision: "1"}]});
    const context = resolveWorkspaceResources(config, "developer", "", new Date());
    expect(context.blockers.map(blocker => blocker.code)).toEqual(expect.arrayContaining(["SCOPED_EXECUTION_UNSUPPORTED", "EXTERNAL_CONTEXT_UNAVAILABLE"]));
  });
  it("keeps optional, excluded and expired resources explainable without granting tools", () => {
    const config = projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1", resources: [{id: "arch", name: "Architecture", kind: "instruction", content: "Use APIs", roles: ["architect"], status: "verified"}, {id: "expired", name: "Expired", kind: "instruction", content: "Old", expiresAt: "2020-01-01T00:00:00Z", status: "verified"}]});
    const context = resolveWorkspaceResources(config, "developer", "Base", new Date("2026-12-09"));
    expect(context.instructions).toBe("Base");
    expect(context.resources.every(resource => resource.selection === "excluded")).toBe(true);
  });
});
