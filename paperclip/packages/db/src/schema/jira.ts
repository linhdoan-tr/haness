import { pgTable, uuid, text, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { issues } from "./issues.js";
import { projects } from "./projects.js";

/**
 * Per-company Jira connection used to pull issues in for tracking. One row per
 * company. The API token is stored encrypted (AES-256-GCM) in `encryptedToken`,
 * never in plaintext — see server/src/services/jira/crypto.ts.
 */
export const jiraConnections = pgTable(
  "jira_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    // Jira site base URL, e.g. https://your-domain.atlassian.net
    baseUrl: text("base_url").notNull(),
    // Atlassian account email that owns the API token.
    email: text("email").notNull(),
    // AES-256-GCM sealed API token (base64 of iv|tag|ciphertext).
    encryptedToken: text("encrypted_token").notNull(),
    // Optional default JQL filter shown on the Jira list page.
    defaultJql: text("default_jql"),
    createdByUserId: text("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyUq: uniqueIndex("jira_connections_company_uq").on(table.companyId),
  }),
);

/**
 * Link between a Jira issue and the native Paperclip issue created to track it.
 * One row per (company, Jira key). `lastJiraStatus` is the status captured on
 * the most recent pull/sync, so the tracking task mirrors Jira.
 */
export const jiraIssueLinks = pgTable(
  "jira_issue_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    jiraKey: text("jira_key").notNull(),
    jiraId: text("jira_id"),
    // The Paperclip issue created to track this Jira issue.
    issueId: uuid("issue_id").notNull().references(() => issues.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    lastJiraStatus: text("last_jira_status"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    companyKeyUq: uniqueIndex("jira_issue_links_company_key_uq").on(table.companyId, table.jiraKey),
    issueIdx: index("jira_issue_links_issue_idx").on(table.issueId),
  }),
);
