import { onAgentTaskScheduling } from "./agent-task-signals.js";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { agentTasks, agentTaskRuns, companies, type Db } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { agentTaskExecutor, type AgentTaskExecutorDeps } from "./agent-task-executor.js";
import type { AuthorizationActor } from "./authorization.js";

/**
 * Feature (2): auto-orchestrator.
 *
 * An event-driven scheduler that automatically runs agent tasks the moment they are
 * `ready` (reviewed, all dependencies completed), so an approved plan executes
 * itself instead of waiting for a human to press Run on every task. Independent
 * ready tasks run in parallel up to a per-company concurrency cap; a task is only
 * started when it has no in-flight run, so dependency ordering and the DAG that
 * `unblockDependents` maintains are respected end to end.
 *
 * Ready tasks start after human approval or dependency completion. Operators
 * can opt out with PAPERCLIP_AGENT_TASK_AUTO_RUN=0; command/integration nodes
 * retain their own human approval gates. No idle polling is installed.
 */

/** The orchestrator acts as the system, not any user or agent. */
const SYSTEM_ACTOR: AuthorizationActor = { type: "none", source: "none" };

/** In-flight run statuses that mean a task is already executing (do not start another). */
const INFLIGHT_RUN_STATUSES = ["queued", "running"];

function autoRunEnabled(): boolean {
  const v = (process.env.PAPERCLIP_AGENT_TASK_AUTO_RUN ?? "").trim().toLowerCase();
  return !["0","false","no","off"].includes(v);
}

function perCompanyConcurrency(): number {
  const n = Number(process.env.PAPERCLIP_AGENT_TASK_AUTO_RUN_CONCURRENCY);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.trunc(n), 20) : 2;
}

export function createAgentTaskOrchestrator(db: Db, deps: AgentTaskExecutorDeps = {}) {
  const executor = agentTaskExecutor(db, deps);
  let unsubscribe: (()=>void) | null = null;
  const pending = new Set<string>();
  let ticking = false;

  async function tick(companyId?: string): Promise<void> {
    if(companyId) pending.add(companyId);
    if (ticking) return; // never overlap ticks
    ticking = true;
    pending.clear();
    try {
      const ready = await db
        .select({
          id: agentTasks.id,
          companyId: agentTasks.companyId,
          dependsOnTaskIds: agentTasks.dependsOnTaskIds,
        })
        .from(agentTasks)
        .innerJoin(companies,eq(companies.id,agentTasks.companyId))
        .where(and(eq(companies.status,"active"),eq(agentTasks.status, "ready"), isNotNull(agentTasks.workflowDefinitionId)));
      if (ready.length === 0) return;

      // Per-company concurrency cap: group ready tasks by company.
      const byCompany = new Map<string, typeof ready>();
      for (const task of ready) {
        const list = byCompany.get(task.companyId) ?? [];
        list.push(task);
        byCompany.set(task.companyId, list);
      }

      const cap = perCompanyConcurrency();
      for (const [companyId, tasks] of byCompany) {
        // How many of this company's tasks are already executing (a queued/running
        // run row is the reliable guard — it exists the moment start() returns,
        // before execute() flips the task to `running`).
        const inflight = await db
          .select({ taskId: agentTaskRuns.taskId })
          .from(agentTaskRuns)
          .where(and(eq(agentTaskRuns.companyId, companyId), inArray(agentTaskRuns.status, INFLIGHT_RUN_STATUSES)));
        const busyTaskIds = new Set(inflight.map(r => r.taskId));
        let budget = cap - busyTaskIds.size;
        if (budget <= 0) continue;

        for (const task of tasks) {
          if (budget <= 0) break;
          if (busyTaskIds.has(task.id)) continue; // already executing
          // Defensive: confirm every declared dependency is completed before starting.
          const depIds = task.dependsOnTaskIds ?? [];
          if (depIds.length > 0) {
            const depRows = await db
              .select({ id: agentTasks.id, status: agentTasks.status })
              .from(agentTasks)
              .where(and(eq(agentTasks.companyId, companyId), inArray(agentTasks.id, depIds)));
            const allDone = depIds.every(d => depRows.find(r => r.id === d)?.status === "completed");
            if (!allDone) continue;
          }
          try {
            await executor.start(companyId, SYSTEM_ACTOR, task.id, {});
            busyTaskIds.add(task.id);
            budget -= 1;
          } catch (err) {
            logger.warn({ err, taskId: task.id, companyId }, "Auto-orchestrator could not start a ready agent task");
          }
        }
      }
    } catch (err) {
      logger.warn({ err }, "Agent-task auto-orchestrator tick failed");
    } finally {
      ticking = false;
      if(pending.size) {pending.clear();queueMicrotask(()=>void tick());}
    }
  }

  return {
    /** Subscribe to scheduling signals and reconcile ready tasks once at startup. */
    start(): void {
      if (unsubscribe || !autoRunEnabled()) return;
      unsubscribe=onAgentTaskScheduling(companyId=>void tick(companyId));
      void tick();
      logger.info({ perCompanyConcurrency: perCompanyConcurrency() }, "Agent-task event scheduler enabled");
    },
    stop(): void { unsubscribe?.(); unsubscribe=null; executor.stopRecovery(); },
    /**
     * One-shot at startup: resume runs interrupted by a crash/restart. With the
     * durable Postgres checkpointer they continue from their last completed node.
     * Runs regardless of the auto-run flag (an in-progress run should always finish).
     */
    async recover(canRun?: () => boolean): Promise<number> {
      try {
        return await executor.resumeInterruptedRuns(canRun);
      } catch (err) {
        logger.warn({ err }, "Agent-task run recovery failed");
        return 0;
      }
    },
    /** Exposed for tests: run one scheduling pass synchronously. */
    tick,
  };
}
