import type { Db } from "@paperclipai/db";
import { jiraConnections } from "@paperclipai/db";
import { jiraService } from "./service.js";

interface Logger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
}

/**
 * Phase 3: periodic two-way Jira sync. Every
 * PAPERCLIP_JIRA_SYNC_INTERVAL_MINUTES minutes, every organization with a Jira
 * connection pushes its Paperclip status changes to Jira and pulls Jira status
 * back. Off by default (interval 0/unset) so background Jira traffic is opt-in.
 * Returns a stop function.
 */
export function startJiraAutoSync(db: Db, logger: Logger): () => void {
  const minutes = Number(process.env.PAPERCLIP_JIRA_SYNC_INTERVAL_MINUTES ?? "0");
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return () => {};
  }
  const svc = jiraService(db);
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const rows = await db.select({ companyId: jiraConnections.companyId }).from(jiraConnections);
      for (const row of rows) {
        try {
          const result = await svc.syncAll(row.companyId);
          if (result.pushed || result.pulled) {
            logger.info({ companyId: row.companyId, ...result }, "jira auto-sync");
          }
        } catch (err) {
          logger.warn({ err, companyId: row.companyId }, "jira auto-sync failed for company");
        }
      }
    } catch (err) {
      logger.warn({ err }, "jira auto-sync sweep failed");
    } finally {
      running = false;
    }
  };

  const interval = setInterval(() => void tick(), minutes * 60_000);
  interval.unref?.();
  logger.info({ minutes }, "jira auto-sync enabled");
  return () => clearInterval(interval);
}
