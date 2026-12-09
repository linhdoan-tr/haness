import { z } from "zod";
import { workflowDefinitionTaskTypeSchema } from "./workflow-definitions.js";

/**
 * Agent Task module contracts.
 *
 * An agent task is a unit of delegated work: it belongs to a project, is bound to
 * a workflow definition (the agent flow that runs it), and carries an agent-ready
 * specification (objective, scope, inputs, deliverables, tests). Distinct from the
 * core `issues` entity; the two do not share storage.
 */

export const AGENT_TASK_STATUSES = [
  "draft",
  "spec_review",
  "ready",
  "running",
  "needs_input",
  "needs_review",
  "blocked",
  "completed",
  "cancelled",
] as const;
export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number];

export const AGENT_TASK_PRIORITIES = ["low", "medium", "high", "critical"] as const;
export type AgentTaskPriority = (typeof AGENT_TASK_PRIORITIES)[number];

export const AGENT_TASK_INPUT_KINDS = [
  "Knowledge",
  "Jira",
  "Repository",
  "API contract",
  "Test data",
  "Attachment",
] as const;

export const AGENT_TASK_TEST_STATUSES = ["Pending", "Passed", "Failed"] as const;

export const agentTaskInputRefSchema = z
  .object({
    kind: z.string().trim().min(1).max(60),
    ref: z.string().trim().max(500).default(""),
    name: z.string().max(300).optional(),
  })
  .strict();
export type AgentTaskInputRef = z.infer<typeof agentTaskInputRefSchema>;

export const agentTaskTestCaseSchema = z
  .object({
    name: z.string().max(300).default(""),
    ac: z.string().max(120).default(""),
    given: z.string().max(2000).default(""),
    when: z.string().max(2000).default(""),
    then: z.string().max(2000).default(""),
    status: z.enum(AGENT_TASK_TEST_STATUSES).default("Pending"),
  })
  .strict();
export type AgentTaskTestCase = z.infer<typeof agentTaskTestCaseSchema>;

export const agentTaskQuestionSchema = z
  .object({
    text: z.string().max(1000).default(""),
    answer: z.string().max(2000).default(""),
  })
  .strict();
export type AgentTaskQuestion = z.infer<typeof agentTaskQuestionSchema>;

export const agentTaskSpecSchema = z
  .object({
    objective: z.string().max(4000).default(""),
    scope: z.string().max(4000).default(""),
    exclude: z.string().max(4000).default(""),
    expect: z.string().max(4000).default(""),
    criteria: z.string().max(4000).default(""),
    command: z.string().max(1000).default(""),
    inputs: z.array(agentTaskInputRefSchema).max(50).default([]),
    outputs: z.array(z.string().max(200)).max(50).default([]),
    outputDescriptions: z.record(z.string().max(200), z.string().max(4000)).optional(),
    tests: z.array(agentTaskTestCaseSchema).max(100).default([]),
    questions: z.array(agentTaskQuestionSchema).max(50).default([]),
  })
  .strict();
export type AgentTaskSpecV1 = z.infer<typeof agentTaskSpecSchema>;

export function emptyAgentTaskSpec(): AgentTaskSpecV1 {
  return { objective: "", scope: "", exclude: "", expect: "", criteria: "", command: "", inputs: [], outputs: [], tests: [], questions: [] };
}

const titleSchema = z.string().trim().min(1).max(300);
const typeSchema = workflowDefinitionTaskTypeSchema;
const uuidField = z.string().uuid();

export const createAgentTaskSchema = z
  .object({
    title: titleSchema,
    type: typeSchema,
    priority: z.enum(AGENT_TASK_PRIORITIES).default("medium"),
    projectId: uuidField.nullable().optional(),
    workflowDefinitionId: uuidField.nullable().optional(),
    /** Single-agent execution (mutually exclusive with workflowDefinitionId). */
    assigneeAgentId: uuidField.nullable().optional(),
    jiraKey: z.string().trim().max(60).optional(),
    repo: z.string().trim().max(200).optional(),
    branch: z.string().trim().max(200).optional(),
    ownerUserId: z.string().trim().max(200).optional(),
    spec: agentTaskSpecSchema.optional().default(emptyAgentTaskSpec()),
  })
  .strict();
export type CreateAgentTaskInput = z.infer<typeof createAgentTaskSchema>;

export const updateAgentTaskSchema = z
  .object({
    expectedRevision: z.number().int().min(1).optional(),
    title: titleSchema.optional(),
    type: typeSchema.optional(),
    priority: z.enum(AGENT_TASK_PRIORITIES).optional(),
    status: z.enum(AGENT_TASK_STATUSES).optional(),
    projectId: uuidField.nullable().optional(),
    workflowDefinitionId: uuidField.nullable().optional(),
    assigneeAgentId: uuidField.nullable().optional(),
    jiraKey: z.string().trim().max(60).nullable().optional(),
    repo: z.string().trim().max(200).nullable().optional(),
    branch: z.string().trim().max(200).nullable().optional(),
    ownerUserId: z.string().trim().max(200).nullable().optional(),
    spec: agentTaskSpecSchema.optional(),
  })
  .strict()
  .refine(value => Object.values(value).some(field => field !== undefined), "Provide at least one field to update");
export type UpdateAgentTaskInput = z.infer<typeof updateAgentTaskSchema>;

export const listAgentTasksSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    status: z.enum(AGENT_TASK_STATUSES).optional(),
    projectId: uuidField.optional(),
    workflowDefinitionId: uuidField.optional(),
  })
  .strict();
