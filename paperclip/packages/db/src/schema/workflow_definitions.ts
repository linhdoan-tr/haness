import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { WorkflowDefinitionSnapshotV1, WorkflowGraph } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { agents } from "./agents.js";

const emptyGraph: WorkflowGraph = { nodes: [], edges: [] };

/**
 * A workflow definition: the declared agent flow for a task type, stored as a
 * directed graph. Distinct from the minimal `workflows` (name + prompt) table.
 */
export const workflowDefinitions = pgTable(
  "workflow_definitions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    taskType: text("task_type").notNull(),
    description: text("description"),
    status: text("status").notNull().default("draft"),
    version: text("version").notNull().default("1.0"),
    graph: jsonb("graph").$type<WorkflowGraph>().notNull().default(emptyGraph),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    createdByUserId: text("created_by_user_id"),
    updatedByAgentId: uuid("updated_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => ({
    companyStatusIdx: index("workflow_definitions_company_status_idx").on(table.companyId, table.status),
    companyTaskTypeIdx: index("workflow_definitions_company_task_type_idx").on(table.companyId, table.taskType),
  }),
);

/** A frozen snapshot published from a workflow definition, one row per version. */
export const workflowDefinitionVersions = pgTable(
  "workflow_definition_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id").notNull().references(() => workflowDefinitions.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    snapshot: jsonb("snapshot").$type<WorkflowDefinitionSnapshotV1>().notNull(),
    releaseNote: text("release_note"),
    createdByAgentId: uuid("created_by_agent_id").references(() => agents.id, { onDelete: "set null" }),
    createdByUserId: text("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  table => ({
    workflowVersionUq: uniqueIndex("workflow_definition_versions_workflow_version_uq").on(
      table.workflowId,
      table.version,
    ),
    companyWorkflowIdx: index("workflow_definition_versions_company_workflow_idx").on(
      table.companyId,
      table.workflowId,
      table.createdAt,
    ),
  }),
);
