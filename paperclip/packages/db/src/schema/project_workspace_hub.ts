import { foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ProjectWorkspaceProfileConfig, WorkspaceContextManifest } from "@paperclipai/shared";
import { projects } from "./projects.js";
import { projectWorkspaceProfiles, projectWorkspaceProfileVersions } from "./project_workspace_profiles.js";
import { agentTaskRuns } from "./agent_task_runs.js";
import { agentTasks } from "./agent_tasks.js";

export const projectWorkspaceChanges = pgTable("project_workspace_changes", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(), projectId: uuid("project_id").notNull(), profileId: uuid("profile_id").notNull(),
  draftRevision: integer("draft_revision").notNull(), baseVersion: integer("base_version"),
  configHash: text("config_hash").notNull(), config: jsonb("config").$type<ProjectWorkspaceProfileConfig>().notNull(),
  status: text("status").notNull().default("pending"), requestedBy: text("requested_by").notNull(),
  reviewedBy: text("reviewed_by"), reason: text("reason").notNull(), reviewReason: text("review_reason"),
  createdAt: timestamp("created_at", {withTimezone: true}).notNull().defaultNow(), reviewedAt: timestamp("reviewed_at", {withTimezone: true}),
}, table => ({
  profileFk: foreignKey({columns: [table.companyId, table.projectId, table.profileId], foreignColumns: [projectWorkspaceProfiles.companyId, projectWorkspaceProfiles.projectId, projectWorkspaceProfiles.id]}),
  profileIdx: index("project_workspace_changes_profile_idx").on(table.companyId, table.projectId, table.profileId, table.createdAt),
}));

/** Live denies are independent of published configuration and cannot be rolled back. */
export const projectWorkspaceSecurity = pgTable("project_workspace_security", {
  projectId: uuid("project_id").primaryKey(), companyId: uuid("company_id").notNull(),
  authEpoch: integer("auth_epoch").notNull().default(1),
  revokedVersionIds: jsonb("revoked_version_ids").$type<string[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", {withTimezone: true}).notNull().defaultNow(),
}, table => ({projectFk: foreignKey({columns: [table.companyId, table.projectId], foreignColumns: [projects.companyId, projects.id]})}));

export const projectWorkspaceContextSnapshots = pgTable("project_workspace_context_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(), companyId: uuid("company_id").notNull(), projectId: uuid("project_id").notNull(),
  profileId: uuid("profile_id").notNull(), version: integer("version").notNull(), requester: text("requester").notNull(), hash: text("hash").notNull(),
  authEpoch: integer("auth_epoch").notNull(), manifest: jsonb("manifest").$type<WorkspaceContextManifest>().notNull(),
  createdAt: timestamp("created_at", {withTimezone: true}).notNull().defaultNow(), expiresAt: timestamp("expires_at", {withTimezone: true}).notNull(),
}, table => ({
  profileFk: foreignKey({columns: [table.companyId, table.projectId, table.profileId], foreignColumns: [projectWorkspaceProfiles.companyId, projectWorkspaceProfiles.projectId, projectWorkspaceProfiles.id]}),
  versionFk: foreignKey({columns: [table.profileId, table.version], foreignColumns: [projectWorkspaceProfileVersions.profileId, projectWorkspaceProfileVersions.version]}),
  projectIdx: index("project_workspace_context_snapshots_project_idx").on(table.companyId, table.projectId, table.createdAt),
  hashIdx: uniqueIndex("project_workspace_context_snapshots_id_hash_uq").on(table.id, table.hash),
}));

export const projectWorkspaceExecutionRequests = pgTable("project_workspace_execution_requests", {
  id: uuid("id").primaryKey().defaultRandom(), companyId: uuid("company_id").notNull(), projectId: uuid("project_id").notNull(),
  taskId: uuid("task_id").notNull().references(() => agentTasks.id),
  runId: uuid("run_id").notNull().references(() => agentTaskRuns.id),
  requester: text("requester").notNull(), idempotencyKey: text("idempotency_key").notNull(), requestHash: text("request_hash").notNull(),
  createdAt: timestamp("created_at", {withTimezone: true}).notNull().defaultNow(),
}, table => ({
  projectFk: foreignKey({columns: [table.companyId, table.projectId], foreignColumns: [projects.companyId, projects.id]}),
  requestUq: uniqueIndex("project_workspace_execution_requests_key_uq").on(table.companyId, table.requester, table.idempotencyKey),
}));
