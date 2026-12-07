import { describe, expect, it } from "vitest";
import { DEFAULT_WORKFLOW_TASK_TYPE, WORKFLOW_TASK_TYPES, workflowTaskTypeGroups } from "./workflow-task-types.js";
import { createWorkflowDefinitionSchema } from "./workflow-definitions.js";

describe("workflow task type selection", () => {
  it("covers the software lifecycle and technical operations while retaining legacy labels", () => {
    expect(WORKFLOW_TASK_TYPES).toEqual(expect.arrayContaining([
      "Feature Development", "Bug Fix", "Refactoring", "Business Analysis", "Technical Design",
      "Test Development", "Documentation", "Investigation", "Database Change", "Security Fix", "Code Review",
      "Task", "Epic", "User Story", "Subtask", "Spike", "Deployment", "Release", "Incident Response",
      "Data Migration", "Accessibility Testing", "Chore", "Dependency Update", "Environment Setup", "Rollback", "Disaster Recovery",
    ]));
    expect(WORKFLOW_TASK_TYPES).toContain(DEFAULT_WORKFLOW_TASK_TYPE);
    expect(WORKFLOW_TASK_TYPES).not.toContain("Marketing Campaign");
    expect(WORKFLOW_TASK_TYPES).not.toContain("Sales Operations");
    expect(new Set(WORKFLOW_TASK_TYPES).size).toBe(WORKFLOW_TASK_TYPES.length);
  });

  it("retains company-specific types without blank or case-insensitive duplicates", () => {
    const groups = workflowTaskTypeGroups([" Customer Escalation ", "customer escalation", "Bug Fix", "bug fix", "", "   "]);
    expect(groups.find(group => group.label === "Custom task types")?.types).toEqual(["Customer Escalation"]);
    const types = groups.flatMap(group => group.types);
    expect(types.filter(type => type.toLowerCase() === "bug fix")).toEqual(["Bug Fix"]);
  });

  it("preserves free-form task types in the API contract", () => {
    const input = { name: "Company-specific workflow", taskType: " Internal Policy Review " };
    expect(createWorkflowDefinitionSchema.parse(input).taskType).toBe("Internal Policy Review");
    expect(createWorkflowDefinitionSchema.safeParse({ ...input, taskType: "x".repeat(121) }).success).toBe(false);
  });
});
