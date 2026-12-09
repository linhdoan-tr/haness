import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { AgentTaskSpecV1 } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";
import { agents } from "./agents.js";
import { workflowDefinitions } from "./workflow_definitions.js";

const emptySpec: AgentTaskSpecV1 = {
  objective: "",
  scope: "",
  exclude: "",
  expect: "",
  criteria: "",
  command: "",
  inputs: [],
  outputs: [],
  tests: [],
  questions: [],
};

/**
 * An agent task: delegated work bound to a project and a workflow definition,
 * carrying an agent-ready specification. Distinct from the core `issues` entity.
 */
export const agentTasks = pgTable(
  "agent_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    workflowDefinitionId: uuid("workflow_definition_id").references(() => workflowDefinitions.id, { onDelete: "set null" }),
    /**
     * Single-agent execution mode (mutually exclusive with workflowDefinitionId):
     * when set and no workflow is bound, the run synthesizes a one-node graph
     * (start → this agent → end) instead of requiring a full workflow definition.
     */
    assigneeAgentId: uuid("assignee_agent_id").references(() => agents.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("draft"),
    priority: text("priority").notNull().default("medium"),
    jiraKey: text("jira_key"),
    repo: text("repo"),
    branch: text("branch"),
    ownerUserId: text("owner_user_id"),
    /**
     * When this task was created by an agent during a workflow run (the
     * "agents can spawn tasks" flow), the run that produced it. Plain uuid, no
     * FK, to avoid an agent_tasks <-> agent_task_runs schema import cycle; it is
     * a provenance pointer for the UI, not a referential-integrity constraint.
     */
    spawnedByRunId: uuid("spawned_by_run_id"),
    /**
     * Other agent tasks that must reach `completed` before this one may run. The
     * task is kept `blocked` until every dependency is done, then auto-promoted to
     * `ready`; tasks with no (or all-satisfied) deps are independent and may run in
     * parallel. Plain jsonb uuid array — a provenance/ordering pointer, not an FK.
     */
    dependsOnTaskIds: jsonb("depends_on_task_ids").$type<string[]>(),
    version: integer("version").notNull().default(1),
    revision: integer("revision").notNull().default(1),
    spec: jsonb("spec").$type<AgentTaskSpecV1>().notNull().default(emptySpec),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    createdByUserId: text("created_by_user_id"),
    updatedByAgentId: uuid("updated_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => ({
    companyStatusIdx: index("agent_tasks_company_status_idx").on(table.companyId, table.status),
    companyProjectIdx: index("agent_tasks_company_project_idx").on(table.companyId, table.projectId),
    companyWorkflowIdx: index("agent_tasks_company_workflow_idx").on(table.companyId, table.workflowDefinitionId),
  }),
);
