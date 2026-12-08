import type { AgentTaskExecution, AgentTaskStepEvidence } from "@paperclipai/shared";
import { type AnyPgColumn, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { agents } from "./agents.js";
import { agentTasks } from "./agent_tasks.js";
import { issues } from "./issues.js";
import { workflowDefinitions } from "./workflow_definitions.js";

/**
 * One real execution of an agent task against its workflow definition. The
 * executor walks the workflow graph and records a run plus one step per agent
 * node, so the task's progress through its workflow is fully trackable.
 */
export const agentTaskRuns = pgTable(
  "agent_task_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => agentTasks.id, { onDelete: "cascade" }),
    workflowDefinitionId: uuid("workflow_definition_id").references(() => workflowDefinitions.id, { onDelete: "set null" }),
    status: text("status").notNull().default("queued"),
    execution: jsonb("execution").$type<AgentTaskExecution>(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    model: text("model"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdByUserId: text("created_by_user_id"),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => ({
    companyTaskIdx: index("agent_task_runs_company_task_idx").on(table.companyId, table.taskId),
    companyStatusIdx: index("agent_task_runs_company_status_idx").on(table.companyId, table.status),
  }),
);

/** The result of executing one workflow node within a run. */
export const agentTaskRunSteps = pgTable(
  "agent_task_run_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull().references(() => agentTaskRuns.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    nodeName: text("node_name").notNull(),
    nodeType: text("node_type").notNull(),
    role: text("role"),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    agentName: text("agent_name"),
    /**
     * When the step runs through the core issue engine (flag
     * PAPERCLIP_AGENT_TASK_ENGINE), the real issue the engine created and
     * executed for this step. Null for direct-dsh steps. Lazy column ref keeps
     * schema load order independent of the issues module.
     */
    issueId: uuid("issue_id").references((): AnyPgColumn => issues.id, { onDelete: "set null" }),
    model: text("model"),
    status: text("status").notNull().default("pending"),
    stepOrder: integer("step_order").notNull().default(0),
    prompt: text("prompt"),
    output: text("output"),
    error: text("error"),
    evidence: jsonb("evidence").$type<AgentTaskStepEvidence>(),
    usage: jsonb("usage").$type<{ promptTokens?: number; completionTokens?: number }>(),
    /**
     * Follow-up tasks this step PROPOSED. During a run an agent may decide its
     * work decomposes into separately-trackable tasks and emit them with a full
     * spec; they are NOT created yet — they wait for human approval of the run.
     * Null when none proposed.
     */
    proposedTasks: jsonb("proposed_tasks").$type<{
      title: string;
      priority: string;
      objective: string;
      scope: string;
      exclude: string;
      expect: string;
      criteria: string;
      /** Stable key the agent assigned this proposal, referenced by dependsOn. */
      key: string;
      /** Keys of sibling proposals that must finish before this one can run. */
      dependsOn: string[];
    }[]>(),
    /**
     * Hybrid missing-info handling: blocking questions the agent raised (→ task
     * goes `needs_input`) and assumptions it made for minor gaps. Null when the
     * step needed neither.
     */
    clarifications: jsonb("clarifications").$type<{ questions: string[]; assumptions: string[] }>(),
    /**
     * The real agent tasks created from this step's proposals once a human
     * approved the run. {id, title} per created task, so the step can link them.
     * Null until approval creates them.
     */
    spawnedTasks: jsonb("spawned_tasks").$type<{ id: string; title: string }[]>(),
    /**
     * Verdict from a `verification` node: the QA/review step judged the work so
     * far against the task's acceptance criteria. `pass:false` surfaces the run
     * for human review and its `feedback` is injected into the next run so the
     * agents can fix it (the verify/feedback loop). Null for non-verification steps.
     */
    verification: jsonb("verification").$type<{
      pass: boolean;
      score: number | null;
      feedback: string;
      issues: string[];
    }>(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => ({
    runOrderIdx: index("agent_task_run_steps_run_order_idx").on(table.runId, table.stepOrder),
    companyRunIdx: index("agent_task_run_steps_company_run_idx").on(table.companyId, table.runId),
  }),
);
