import { z } from "zod";
import type { AgentTaskPriority } from "./agent-tasks.js";

/**
 * A task an agent proposed during a run. It is NOT created until a human approves
 * the run; approval turns each proposal into a real agent task (status `ready`).
 */
export interface ProposedAgentTask {
  title: string;
  priority: AgentTaskPriority;
  objective: string;
  scope: string;
  exclude: string;
  expect: string;
  criteria: string;
  /** Stable key the agent assigned this proposal, referenced by other proposals' dependsOn. */
  key: string;
  /** Keys of sibling proposals that must finish before this one can run. */
  dependsOn: string[];
}

/** Blocking questions + minor-gap assumptions an agent surfaced during a step (hybrid mode). */
export interface StepClarifications {
  questions: string[];
  assumptions: string[];
}

/**
 * Agent Task execution contracts.
 *
 * A *run* is one real execution of an agent task against its bound workflow
 * definition. The executor walks the workflow graph node by node; each agent
 * node produces one *step* that calls a real LLM (the bound agent / role as the
 * persona). Steps and the run as a whole are persisted so the task's progress is
 * trackable end to end.
 *
 * This is the execution layer for `agent-tasks.ts` (the task entity) and
 * `workflow-definitions.ts` (the graph it runs).
 */

export const AGENT_TASK_RUN_STATUSES = [
  "queued",
  "running",
  "needs_review",
  "completed",
  "failed",
  "cancelled",
] as const;
export type AgentTaskRunStatus = (typeof AGENT_TASK_RUN_STATUSES)[number];

export const AGENT_TASK_RUN_STEP_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
  "skipped",
] as const;
export type AgentTaskRunStepStatus = (typeof AGENT_TASK_RUN_STEP_STATUSES)[number];

/** A run is terminal when no further work will happen on it. */
export function agentTaskRunTerminal(status: AgentTaskRunStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export const startAgentTaskRunSchema = z
  .object({
    /** Optional override of the provider model for every node that has none of its own. */
    model: z.string().trim().max(120).optional(),
  })
  .strict();
export type StartAgentTaskRunInput = z.infer<typeof startAgentTaskRunSchema>;

export const listAgentTaskRunsSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

/** One persisted step of a run — the result of executing a single workflow node. */
export interface AgentTaskRunStep {
  id: string;
  runId: string;
  companyId: string;
  nodeId: string;
  nodeName: string;
  nodeType: string;
  role: string | null;
  /** The bound agent that performed the step, if any. */
  agentId: string | null;
  agentName: string | null;
  /** The core issue the engine created for this step, when run via the issue engine. */
  issueId: string | null;
  /** Tasks this step PROPOSED — awaiting human approval of the run (not yet created). */
  proposedTasks: ProposedAgentTask[] | null;
  /** Real agent tasks created from this step's proposals after a human approved the run. */
  spawnedTasks: { id: string; title: string }[] | null;
  /** Blocking questions / assumptions the agent raised on this step (hybrid missing-info mode). */
  clarifications: StepClarifications | null;
  model: string | null;
  status: AgentTaskRunStepStatus;
  stepOrder: number;
  prompt: string | null;
  output: string | null;
  error: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface AgentTaskRun {
  id: string;
  companyId: string;
  taskId: string;
  workflowDefinitionId: string | null;
  status: AgentTaskRunStatus;
  model: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTaskRunWithSteps extends AgentTaskRun {
  steps: AgentTaskRunStep[];
}
