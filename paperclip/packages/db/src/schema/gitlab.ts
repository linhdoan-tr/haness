import { pgTable, uuid, text, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { projects } from "./projects.js";

/**
 * Per-company GitLab connection used to list repositories and attach them to
 * projects. One row per company. The personal access token is stored encrypted
 * (AES-256-GCM) in `encryptedToken`, never in plaintext — the same sealing used
 * for Jira, see server/src/services/jira/crypto.ts.
 */
export const gitlabConnections = pgTable(
  "gitlab_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    // GitLab base URL, e.g. https://gitlab.com or a self-managed instance.
    baseUrl: text("base_url").notNull(),
    // AES-256-GCM sealed personal access token (base64 of iv|tag|ciphertext).
    encryptedToken: text("encrypted_token").notNull(),
    // The GitLab account the token belongs to, captured at save/test time.
    accountName: text("account_name"),
    createdByUserId: text("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyUq: uniqueIndex("gitlab_connections_company_uq").on(table.companyId),
  }),
);

/**
 * A GitLab repository attached to a Paperclip project. One row per
 * (project, GitLab project). This is a lightweight association used for linking
 * and reference; it does not wire the repo into the execution/clone runner.
 */
export const projectGitlabRepos = pgTable(
  "project_gitlab_repos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    // GitLab numeric project id (stored as text to avoid precision concerns).
    gitlabProjectId: text("gitlab_project_id").notNull(),
    // e.g. "group/subgroup/repo"
    pathWithNamespace: text("path_with_namespace").notNull(),
    name: text("name").notNull(),
    webUrl: text("web_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectRepoUq: uniqueIndex("project_gitlab_repos_project_repo_uq").on(table.projectId, table.gitlabProjectId),
    projectIdx: index("project_gitlab_repos_project_idx").on(table.projectId),
  }),
);
