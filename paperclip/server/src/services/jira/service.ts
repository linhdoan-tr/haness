import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies, issues, jiraConnections, jiraIssueLinks } from "@paperclipai/db";
import { openToken, sealToken } from "./crypto.js";
import {
  getIssue,
  listTransitions,
  searchIssues,
  transitionIssue,
  verifyCredentials,
  type JiraCredentials,
  type JiraIssueSummary,
} from "./client.js";

export interface JiraConnectionInput {
  baseUrl: string;
  email: string;
  token: string;
  defaultJql?: string | null;
}

export interface JiraConnectionView {
  baseUrl: string;
  email: string;
  defaultJql: string | null;
  updatedAt: Date;
}

export interface TrackedIssueView {
  jiraKey: string;
  jiraStatus: string | null;
  issueId: string;
  identifier: string | null;
  title: string;
  status: string;
  projectId: string | null;
  lastSyncedAt: Date;
}

/** Map a Jira status category to a Paperclip issue status. */
function mapStatus(statusCategory: string): string {
  switch (statusCategory) {
    case "done":
      return "done";
    case "indeterminate":
      return "in_progress";
    case "new":
    default:
      return "todo";
  }
}

/** Map a Paperclip issue status to the Jira status category it should land in. */
function paperclipToCategory(status: string): string {
  switch (status) {
    case "done":
    case "cancelled":
      return "done";
    case "in_progress":
    case "blocked":
      return "indeterminate";
    case "todo":
    case "backlog":
    default:
      return "new";
  }
}

export function jiraService(db: Db) {
  async function loadCredentials(companyId: string): Promise<JiraCredentials | null> {
    const row = await db
      .select()
      .from(jiraConnections)
      .where(eq(jiraConnections.companyId, companyId))
      .then((rows) => rows[0] ?? null);
    if (!row) return null;
    return { baseUrl: row.baseUrl, email: row.email, token: openToken(row.encryptedToken) };
  }

  return {
    async getConnection(companyId: string): Promise<JiraConnectionView | null> {
      const row = await db
        .select()
        .from(jiraConnections)
        .where(eq(jiraConnections.companyId, companyId))
        .then((rows) => rows[0] ?? null);
      if (!row) return null;
      return {
        baseUrl: row.baseUrl,
        email: row.email,
        defaultJql: row.defaultJql ?? null,
        updatedAt: row.updatedAt,
      };
    },

    async saveConnection(
      companyId: string,
      input: JiraConnectionInput,
      userId: string | null,
    ): Promise<JiraConnectionView> {
      const now = new Date();
      const encryptedToken = sealToken(input.token);
      const baseUrl = input.baseUrl.trim();
      const email = input.email.trim();
      const defaultJql = input.defaultJql?.trim() || null;
      await db
        .insert(jiraConnections)
        .values({ companyId, baseUrl, email, encryptedToken, defaultJql, createdByUserId: userId, updatedAt: now })
        .onConflictDoUpdate({
          target: jiraConnections.companyId,
          set: { baseUrl, email, encryptedToken, defaultJql, updatedAt: now },
        });
      return { baseUrl, email, defaultJql, updatedAt: now };
    },

    async deleteConnection(companyId: string): Promise<void> {
      await db.delete(jiraConnections).where(eq(jiraConnections.companyId, companyId));
    },

    /** Verify stored credentials; returns the Jira account display name. */
    async testConnection(companyId: string): Promise<string> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No Jira connection is configured for this organization.");
      return verifyCredentials(creds);
    },

    async search(companyId: string, jql: string): Promise<JiraIssueSummary[]> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No Jira connection is configured for this organization.");
      return searchIssues(creds, jql);
    },

    /**
     * Pull a Jira issue in as a native Paperclip tracking task. Creates the
     * issue in `projectId` (or unassigned to a project), with no agent assignee
     * so it is pure tracking and never auto-executes. Idempotent per Jira key:
     * re-importing updates the existing tracking task's status instead of
     * creating a duplicate.
     */
    async importIssue(
      companyId: string,
      params: { jiraKey: string; projectId: string | null; userId: string | null },
    ): Promise<TrackedIssueView> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No Jira connection is configured for this organization.");
      const jira = await getIssue(creds, params.jiraKey);
      const status = mapStatus(jira.statusCategory);

      return db.transaction(async (tx) => {
        const existingLink = await tx
          .select()
          .from(jiraIssueLinks)
          .where(and(eq(jiraIssueLinks.companyId, companyId), eq(jiraIssueLinks.jiraKey, jira.key)))
          .then((rows) => rows[0] ?? null);

        if (existingLink) {
          const [updated] = await tx
            .update(issues)
            .set({ status, title: `${jira.key}: ${jira.summary}` })
            .where(eq(issues.id, existingLink.issueId))
            .returning({ id: issues.id, identifier: issues.identifier, title: issues.title, status: issues.status });
          await tx
            .update(jiraIssueLinks)
            .set({ lastJiraStatus: jira.status, projectId: params.projectId ?? existingLink.projectId, lastSyncedAt: new Date() })
            .where(eq(jiraIssueLinks.id, existingLink.id));
          return {
            jiraKey: jira.key,
            jiraStatus: jira.status,
            issueId: updated.id,
            identifier: updated.identifier,
            title: updated.title,
            status: updated.status,
            projectId: params.projectId ?? existingLink.projectId,
            lastSyncedAt: new Date(),
          };
        }

        // Allocate the human identifier the same way the board does.
        const [company] = await tx
          .select({ prefix: companies.issuePrefix, counter: companies.issueCounter })
          .from(companies)
          .where(eq(companies.id, companyId));
        if (!company) throw new Error("Organization not found.");
        const issueNumber = company.counter + 1;
        await tx.update(companies).set({ issueCounter: issueNumber }).where(eq(companies.id, companyId));
        const identifier = `${company.prefix}-${issueNumber}`;

        const [issue] = await tx
          .insert(issues)
          .values({
            companyId,
            projectId: params.projectId ?? null,
            title: `${jira.key}: ${jira.summary}`,
            description: `Tracked from Jira: ${jira.url}`,
            status,
            scope: "board",
            originKind: "manual",
            createdByUserId: params.userId,
            issueNumber,
            identifier,
          })
          .returning({ id: issues.id, identifier: issues.identifier, title: issues.title, status: issues.status });

        await tx.insert(jiraIssueLinks).values({
          companyId,
          jiraKey: jira.key,
          jiraId: jira.id,
          issueId: issue.id,
          projectId: params.projectId ?? null,
          lastJiraStatus: jira.status,
        });

        return {
          jiraKey: jira.key,
          jiraStatus: jira.status,
          issueId: issue.id,
          identifier: issue.identifier,
          title: issue.title,
          status: issue.status,
          projectId: params.projectId ?? null,
          lastSyncedAt: new Date(),
        };
      });
    },

    async listTracked(companyId: string): Promise<TrackedIssueView[]> {
      const rows = await db
        .select({
          jiraKey: jiraIssueLinks.jiraKey,
          jiraStatus: jiraIssueLinks.lastJiraStatus,
          issueId: issues.id,
          identifier: issues.identifier,
          title: issues.title,
          status: issues.status,
          projectId: jiraIssueLinks.projectId,
          lastSyncedAt: jiraIssueLinks.lastSyncedAt,
        })
        .from(jiraIssueLinks)
        .innerJoin(issues, eq(issues.id, jiraIssueLinks.issueId))
        .where(eq(jiraIssueLinks.companyId, companyId))
        .orderBy(desc(jiraIssueLinks.lastSyncedAt));
      return rows;
    },

    /** Re-pull every tracked issue's status from Jira (one-way Jira → Paperclip). */
    async resync(companyId: string): Promise<{ updated: number }> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No Jira connection is configured for this organization.");
      const links = await db
        .select()
        .from(jiraIssueLinks)
        .where(eq(jiraIssueLinks.companyId, companyId));
      let updated = 0;
      for (const link of links) {
        try {
          const jira = await getIssue(creds, link.jiraKey);
          await db
            .update(issues)
            .set({ status: mapStatus(jira.statusCategory), title: `${jira.key}: ${jira.summary}` })
            .where(eq(issues.id, link.issueId));
          await db
            .update(jiraIssueLinks)
            .set({ lastJiraStatus: jira.status, lastSyncedAt: new Date() })
            .where(eq(jiraIssueLinks.id, link.id));
          updated += 1;
        } catch {
          // Skip issues that can no longer be read (deleted/permission); keep going.
        }
      }
      return { updated };
    },

    /**
     * Push the Paperclip status of tracked tasks back to Jira (Paperclip → Jira).
     * For each task whose Jira status category differs from its Paperclip status,
     * find a transition into the target category and execute it. Stateless: when
     * Jira is already in the right category, nothing is done.
     */
    async pushAll(companyId: string): Promise<{ pushed: number }> {
      const creds = await loadCredentials(companyId);
      if (!creds) throw new Error("No Jira connection is configured for this organization.");
      const links = await db
        .select({ id: jiraIssueLinks.id, jiraKey: jiraIssueLinks.jiraKey, status: issues.status })
        .from(jiraIssueLinks)
        .innerJoin(issues, eq(issues.id, jiraIssueLinks.issueId))
        .where(eq(jiraIssueLinks.companyId, companyId));
      let pushed = 0;
      for (const link of links) {
        try {
          const target = paperclipToCategory(link.status);
          const jira = await getIssue(creds, link.jiraKey);
          if (jira.statusCategory === target) continue;
          const transitions = await listTransitions(creds, link.jiraKey);
          const transition = transitions.find((t) => t.toStatusCategory === target);
          if (!transition) continue;
          await transitionIssue(creds, link.jiraKey, transition.id);
          const after = await getIssue(creds, link.jiraKey);
          await db
            .update(jiraIssueLinks)
            .set({ lastJiraStatus: after.status, lastSyncedAt: new Date() })
            .where(eq(jiraIssueLinks.id, link.id));
          pushed += 1;
        } catch {
          // A missing transition or permission error must not stop the batch.
        }
      }
      return { pushed };
    },

    /** Two-way sync: push Paperclip changes to Jira, then pull Jira status back. */
    async syncAll(companyId: string): Promise<{ pushed: number; pulled: number }> {
      const push = await this.pushAll(companyId);
      const pull = await this.resync(companyId);
      return { pushed: push.pushed, pulled: pull.updated };
    },
  };
}
