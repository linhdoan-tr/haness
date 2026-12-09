import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ProjectWorkspaceProfileConfig } from "@paperclipai/shared";
import { companies } from "./companies.js";
import { projects } from "./projects.js";

/** A named, task-specific configuration for project work. Published versions are immutable. */
export const projectWorkspaceProfiles = pgTable(
  "project_workspace_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    profileKey: text("profile_key").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    currentPublishedVersion: integer("current_published_version"),
    draftConfig: jsonb("draft_config").$type<ProjectWorkspaceProfileConfig>(),
    draftRevision: integer("draft_revision").notNull().default(1),
    draftBaseVersion: integer("draft_base_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyProjectKeyUq: uniqueIndex("project_workspace_profiles_key_uq").on(table.companyId, table.projectId, table.profileKey),
    companyProjectIdUq: uniqueIndex("project_workspace_profiles_company_project_id_uq").on(table.companyId, table.projectId, table.id),
    companyProjectIdx: index("project_workspace_profiles_company_project_idx").on(table.companyId, table.projectId),
    primaryProjectUq: uniqueIndex("project_workspace_profiles_primary_project_uq")
      .on(table.projectId)
      .where(sql`${table.isPrimary} = true`),
    companyProjectFk: foreignKey({
      columns: [table.companyId, table.projectId],
      foreignColumns: [projects.companyId, projects.id],
      name: "project_workspace_profiles_company_project_fk",
    }).onDelete("cascade"),
  }),
);

export const projectWorkspaceProfileVersions = pgTable(
  "project_workspace_profile_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    profileId: uuid("profile_id").notNull().references(() => projectWorkspaceProfiles.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    config: jsonb("config").$type<ProjectWorkspaceProfileConfig>().notNull(),
    changeSummary: text("change_summary"),
    publishedByType: text("published_by_type").notNull(),
    publishedById: text("published_by_id"),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    profileVersionUq: uniqueIndex("project_workspace_profile_versions_profile_version_uq").on(table.profileId, table.version),
    companyProjectProfileIdx: index("project_workspace_profile_versions_company_project_profile_idx")
      .on(table.companyId, table.projectId, table.profileId, table.version),
    companyProjectFk: foreignKey({
      columns: [table.companyId, table.projectId, table.profileId],
      foreignColumns: [projectWorkspaceProfiles.companyId, projectWorkspaceProfiles.projectId, projectWorkspaceProfiles.id],
      name: "project_workspace_profile_versions_company_project_profile_fk",
    }).onDelete("cascade"),
  }),
);
