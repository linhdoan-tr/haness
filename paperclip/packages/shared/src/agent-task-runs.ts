import type { WorkspaceContextPreview } from "./project-workspace-hub.js";
import type { WorkflowGraph } from "./workflow-definitions.js";
import { z } from "zod";
import type { AgentTaskPriority } from "./agent-tasks.js";
import type { ProjectWorkspaceProfileConfig } from "./types/project.js";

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
  workflowDefinitionId?: string;
}

/** Blocking questions + minor-gap assumptions an agent surfaced during a step (hybrid mode). */
export interface StepClarifications {
  questions: string[];
  assumptions: string[];
}

/**
 * Verdict produced by a `verification` node: a QA/review agent judged the work so
 * far against the task's acceptance criteria. `pass:false` surfaces the run for
 * human review and the `feedback` is carried into the next run (verify/feedback loop).
 */
export interface StepVerification {
  pass: boolean;
  score: number | null;
  feedback: string;
  issues: string[];
  /** When not passing, the step (name/id/role) the reviewer chose to send the work back to. */
  route?: string;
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
  "waiting",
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
    workspaceProfileVersionId: z.string().uuid().optional(),
    contextPreviewId: z.string().uuid().optional(),
    idempotencyKey: z.string().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/).optional(),
    contextPreviewHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    repositoryWorkspaceId: z.string().uuid().optional(),
  })
  .strict()
  .refine(value => !value.repositoryWorkspaceId || !!value.workspaceProfileVersionId, "Select a published workspace profile before selecting a repository");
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
  /** Verdict when this step is a `verification` node; null otherwise. */
  verification: StepVerification | null;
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
  evidence?: AgentTaskStepEvidence | null;
}

export interface AgentTaskRun {
  id: string;
  companyId: string;
  taskId: string;
  workflowDefinitionId: string | null;
  execution?: AgentTaskExecution | null;
  status: AgentTaskRunStatus;
  model: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTaskRunWithSteps extends AgentTaskRun {
  evidenceHash?: string;
  steps: AgentTaskRunStep[];
}

/** Versioned, frozen run contract; never reconstruct an active run from mutable definitions. */
export interface AgentTaskExecution {
  version: 1;
  graph: WorkflowGraph;
  task: { title: string; type: string; spec: Record<string, unknown>; projectId: string | null; repo: string | null; branch: string | null; workspaceSource?: { id: string; name: string; cwd: string; repoUrl: string | null } };
  admissionMode?: "local_trusted" | "authenticated";
  taskScopeHash?: string;
  workspaceContext?: WorkspaceContextPreview;
  completionReview?: {evidenceHash: string; reviewedBy: string; reviewedAt: string; reason: string};
  workspaceProfile?: {
    versionId: string;
    profileId: string;
    version: number;
    config: ProjectWorkspaceProfileConfig;
    sha256: string;
  };
  // A workspace is a DIRECTORY (`cwd`) on `machine`, not necessarily a Git repo; it
  // may contain zero or many nested Git repos. Per-run isolation is a directory copy,
  // so parallel tasks never share files. Portable restore uses a tar snapshot
  // (`snapshot*`). The git fields (`repository`/`branch`/`baseCommit`/`bundle*`) are
  // retained only so runs started under the old git-worktree contract still parse; the
  // current runtime never reads them.
  workspace?: {
    cwd: string;
    machine: string;
    snapshotKey?: string;
    snapshotSha256?: string;
    snapshotStorage?: string;
    repository?: string;
    branch?: string;
    baseCommit?: string;
    bundleKey?: string;
    bundleSha256?: string;
    bundleStorage?: string;
  };
  checkpoint: { mode: "postgres" | "memory"; durable: boolean; error?: string };
  events: Array<{ at: string; kind: string; message: string; stepId?: string }>;
}
export interface AgentTaskStepEvidence {
  machine?: string;
  cwd?: string;
  runtime?: string;
  attempts?: number;
  baseCommit?: string;
  command?: { value: string; exitCode: number | null; stdout: string; stderr: string; startedAt: string; finishedAt: string };
  changes?: { diff: string; files: string[]; head: string; capturedAt: string };
  artifacts?: Array<{ name: string; path: string; sha256: string; byteSize: number; capturedAt: string; objectKey?: string }>;
  review?: { kind: "approval" | "questions" | "command" | "recovery"; questions?: string[]; answers?: string[]; decision?: "approved" | "rejected"; actorId?: string; decidedAt?: string };
  /**
   * Clarification rounds for an agent node: each entry is one question/answer exchange.
   * The agent asks `questions` (with its `output` at that point); the human supplies
   * `answers`; the agent is then re-invoked with the Q&A injected, producing the next
   * round or the final result. Persisted so re-entry on resume is deterministic (the
   * node is not re-run against the model for a round whose output is already recorded).
   */
  clarification?: Array<{ questions: string[]; answers?: string[]; output: string }>;
  /**
   * Feedback a quality gate (review/QA/verification) left for this node to address when the
   * work was sent back to it. Injected into the node's next prompt, then cleared once consumed.
   */
  reviewFeedback?: { feedback?: string; issues?: string[] };
  runtimeEvents?: Array<{ type: string; message: string; at: string }>;
  toolCalls?: Array<{ name: string; input?: string; output?: string; at: string }>;
}
export const approveAgentTaskRunSchema = z.object({ workflowDefinitionId: z.string().uuid().optional() }).strict();
export const resumeAgentTaskRunSchema = z.object({ stepId: z.string().uuid(), answers: z.array(z.string().trim().min(1).max(4000)).max(50).optional(), confirmRecovery: z.boolean().optional() }).strict();
