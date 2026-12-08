import { z } from "zod";
export { DEFAULT_WORKFLOW_TASK_TYPE, WORKFLOW_TASK_TYPE_GROUPS, WORKFLOW_TASK_TYPES, workflowTaskTypeGroups } from "./workflow-task-types.js";

/**
 * Workflow Management module contracts.
 *
 * A workflow definition declares, for a task type, which agents (by role) run and
 * in what order the task reaches "done": a directed graph of nodes (Start, Agent,
 * Condition, Approval, End, …) connected by edges. These are the shared types and
 * validators used across db schema, backend routes/services and the frontend.
 *
 * This is a distinct entity from the minimal `workflows` (name + prompt) used by the
 * cases subsystem; the two do not share storage or contracts.
 */

export const WORKFLOW_NODE_TYPES = [
  "start",
  "agent",
  "condition",
  "parallel",
  "join",
  "verification",
  "command",
  "approval",
  "integration",
  "subflow",
  "debate",
  "end",
] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];

export const WORKFLOW_AGENT_ROLES = [
  "BA",
  "Architect",
  "DEV",
  "QA",
  "Reviewer",
  "Security",
  "DBA",
  "Writer",
  "Investigator",
] as const;
export type WorkflowAgentRole = (typeof WORKFLOW_AGENT_ROLES)[number];

export const WORKFLOW_RUNTIMES = ["DeepSeek Harness", "Direct DeepSeek", "Kiro", "Codex", "Claude Code", "Local Agent"] as const;

/** Execution runtimes the executor can actually drive today. */
export const WORKFLOW_EXECUTABLE_RUNTIMES = ["DeepSeek Harness", "Direct DeepSeek"] as const;

export const WORKFLOW_ASSIGNMENT_STRATEGIES = [
  "Dynamic capability matching",
  "Prefer previous machine",
  "Designated agent pool",
] as const;

export const WORKFLOW_DEFINITION_STATUSES = ["draft", "published", "archived"] as const;
export type WorkflowDefinitionStatus = (typeof WORKFLOW_DEFINITION_STATUSES)[number];

const nodeId = z.string().trim().min(1).max(64);

export const workflowNodeSchema = z
  .object({
    id: nodeId,
    name: z.string().trim().min(1).max(200),
    type: z.enum(WORKFLOW_NODE_TYPES),
    role: z.string().trim().max(64).optional().default(""),
    /** Bound Paperclip agent that performs this node when the task runs. Null/absent = resolve by role at run time. */
    agentId: z.string().uuid().nullish(),
    /** Optional model override for this node's agent (e.g. "deepseek-chat"); absent = executor default. */
    model: z.string().trim().max(120).optional().default(""),
    /** Execution runtime for this node (e.g. "DeepSeek Harness" = run via the dsh agent). Empty = executor default. */
    runtime: z.string().trim().max(60).optional().default(""),
    instructions: z.string().max(4000).optional().default(""),
    capabilities: z.string().max(2000).optional().default(""),
    inputs: z.string().max(2000).optional().default(""),
    outputs: z.string().max(2000).optional().default(""),
    assignment: z.string().max(120).optional().default(""),
    runtimes: z.array(z.string().max(60)).max(20).optional().default([]),
    command: z.string().max(2000).optional().default(""),
    subflowId: z.string().uuid().optional(),
    integration: z.object({ url: z.string().url().max(2000), method: z.enum(["GET", "POST"]).default("POST") }).strict().optional(),
    /** Config for a `debate` node: a bounded proponent⇄opponent exchange that resolves to one decision. */
    debate: z.object({ opponentRole: z.string().trim().max(64), rounds: z.number().int().min(1).max(6).default(2) }).strict().optional(),
    condition: z.string().max(2000).optional().default(""),
    timeout: z.number().int().min(0).max(100_000).optional().default(60),
    retries: z.number().int().min(0).max(100).optional().default(2),
    x: z.number().min(0).max(100_000).default(0),
    y: z.number().min(0).max(100_000).default(0),
  })
  .strict();
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;

export const workflowEdgeSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    from: nodeId,
    to: nodeId,
    label: z.string().max(200).optional().default(""),
  })
  .strict();
export type WorkflowEdge = z.infer<typeof workflowEdgeSchema>;

export const workflowGraphSchema = z
  .object({
    nodes: z.array(workflowNodeSchema).max(200),
    edges: z.array(workflowEdgeSchema).max(500),
  })
  .strict();
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>;

const emptyGraph: WorkflowGraph = { nodes: [], edges: [] };

export const workflowDefinitionNameSchema = z.string().trim().min(1).max(200);
export const workflowDefinitionTaskTypeSchema = z.string().trim().min(1).max(120);
export const workflowDefinitionDescriptionSchema = z.string().trim().max(2000);
export const workflowDefinitionVersionSchema = z
  .string()
  .trim()
  .regex(/^\d{1,4}\.\d{1,4}$/, "Version must look like 1.0");

export const createWorkflowDefinitionSchema = z
  .object({
    name: workflowDefinitionNameSchema,
    taskType: workflowDefinitionTaskTypeSchema,
    description: workflowDefinitionDescriptionSchema.optional(),
    graph: workflowGraphSchema.optional().default(emptyGraph),
  })
  .strict();
export type CreateWorkflowDefinitionInput = z.infer<typeof createWorkflowDefinitionSchema>;

export const updateWorkflowDefinitionSchema = z
  .object({
    name: workflowDefinitionNameSchema.optional(),
    taskType: workflowDefinitionTaskTypeSchema.optional(),
    description: workflowDefinitionDescriptionSchema.optional(),
    graph: workflowGraphSchema.optional(),
    status: z.enum(WORKFLOW_DEFINITION_STATUSES).optional(),
  })
  .strict()
  .refine(
    value => Object.values(value).some(field => field !== undefined),
    "Provide at least one field to update",
  );
export type UpdateWorkflowDefinitionInput = z.infer<typeof updateWorkflowDefinitionSchema>;

export const listWorkflowDefinitionsSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    status: z.enum(WORKFLOW_DEFINITION_STATUSES).optional(),
  })
  .strict();

export const publishWorkflowDefinitionSchema = z
  .object({
    version: workflowDefinitionVersionSchema.optional(),
    releaseNote: z.string().trim().max(2000).optional(),
  })
  .strict();
export type PublishWorkflowDefinitionInput = z.infer<typeof publishWorkflowDefinitionSchema>;

/** A frozen, published snapshot of a workflow definition, stored per version. */
export interface WorkflowDefinitionSnapshotV1 {
  name: string;
  taskType: string;
  description: string | null;
  graph: WorkflowGraph;
}
