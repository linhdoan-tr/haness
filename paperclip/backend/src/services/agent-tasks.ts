import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { agents, agentTasks, agentTaskRuns, agentTaskRunSteps, projects, workflowDefinitions, type Db } from "@paperclipai/db";
import type { AgentTaskStatus, CreateAgentTaskInput, UpdateAgentTaskInput } from "@paperclipai/shared";
import { emptyAgentTaskSpec } from "@paperclipai/shared";
import { badRequest, notFound } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { persistActivity, publishActivity } from "./activity-log.js";

async function loadTask(db: Db, companyId: string, id: string) {
  const [row] = await db
    .select({ task: agentTasks, workflowType: workflowDefinitions.taskType })
    .from(agentTasks)
    .leftJoin(workflowDefinitions, and(eq(workflowDefinitions.id, agentTasks.workflowDefinitionId), eq(workflowDefinitions.companyId, agentTasks.companyId)))
    .where(and(eq(agentTasks.companyId, companyId), eq(agentTasks.id, id)));
  if (!row) throw notFound("Task not found");
  return { ...row.task, type: row.workflowType ?? row.task.type };
}

/** Keep the project and workflow links inside the same company (tenant integrity). */
async function assertLinksInCompany(
  db: Db,
  companyId: string,
  links: { projectId?: string | null; workflowDefinitionId?: string | null; assigneeAgentId?: string | null },
) {
  let workflowType: string | undefined;
  if (links.projectId) {
    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, links.projectId), eq(projects.companyId, companyId)));
    if (!project) throw badRequest("Project not found in this company");
  }
  // A task runs EITHER a multi-agent workflow OR a single assigned agent, never both.
  if (links.workflowDefinitionId && links.assigneeAgentId) {
    throw badRequest("A task runs either a workflow or a single agent, not both.");
  }
  if (links.workflowDefinitionId) {
    const [workflow] = await db
      .select({ id: workflowDefinitions.id, taskType: workflowDefinitions.taskType })
      .from(workflowDefinitions)
      .where(and(eq(workflowDefinitions.id, links.workflowDefinitionId), eq(workflowDefinitions.companyId, companyId)));
    if (!workflow) throw badRequest("Workflow not found in this company");
    workflowType = workflow.taskType;
  }
  if (links.assigneeAgentId) {
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, links.assigneeAgentId), eq(agents.companyId, companyId)));
    if (!agent) throw badRequest("Assigned agent not found in this company");
  }
  return workflowType;
}

/**
 * Promote tasks that were waiting on `completedTaskId`: any `blocked` task whose
 * every dependency has now reached `completed` becomes `ready` (runnable).
 * Independent tasks are untouched. Scans the company's blocked tasks and filters
 * dependency membership in JS (jsonb array), which is fine at this scale.
 */
async function unblockDependents(db: Db, companyId: string, completedTaskId: string) {
  const blocked = await db
    .select({ id: agentTasks.id, dependsOnTaskIds: agentTasks.dependsOnTaskIds })
    .from(agentTasks)
    .where(and(eq(agentTasks.companyId, companyId), eq(agentTasks.status, "blocked")));
  const dependents = blocked.filter(task => (task.dependsOnTaskIds ?? []).includes(completedTaskId));
  for (const task of dependents) {
    const deps = task.dependsOnTaskIds ?? [];
    if (deps.length === 0) continue;
    const depRows = await db
      .select({ id: agentTasks.id, status: agentTasks.status })
      .from(agentTasks)
      .where(and(eq(agentTasks.companyId, companyId), inArray(agentTasks.id, deps)));
    const allDone = deps.every(depId => depRows.find(row => row.id === depId)?.status === "completed");
    if (allDone) {
      await db
        .update(agentTasks)
        .set({ status: "ready", updatedAt: new Date() })
        .where(and(eq(agentTasks.id, task.id), eq(agentTasks.companyId, companyId)));
    }
  }
}

function actorColumns(actor: AuthorizationActor) {
  return {
    agentId: actor.type === "agent" ? actor.agentId ?? null : null,
    userId: actor.type === "board" ? actor.userId ?? null : null,
  };
}

function activityActor(actor: AuthorizationActor) {
  return actor.type === "agent"
    ? { actorType: "agent" as const, actorId: actor.agentId!, agentId: actor.agentId! }
    : { actorType: "user" as const, actorId: actor.userId ?? "board" };
}

export function agentTaskService(db: Db) {
  return {
    async list(
      companyId: string,
      options: { limit: number; offset: number; status?: AgentTaskStatus; projectId?: string; workflowDefinitionId?: string },
    ) {
      const filters = [eq(agentTasks.companyId, companyId)];
      if (options.status) filters.push(eq(agentTasks.status, options.status));
      if (options.projectId) filters.push(eq(agentTasks.projectId, options.projectId));
      if (options.workflowDefinitionId) filters.push(eq(agentTasks.workflowDefinitionId, options.workflowDefinitionId));
      const records = await db
        .select({ task: agentTasks, workflowType: workflowDefinitions.taskType })
        .from(agentTasks)
        .leftJoin(workflowDefinitions, and(eq(workflowDefinitions.id, agentTasks.workflowDefinitionId), eq(workflowDefinitions.companyId, agentTasks.companyId)))
        .where(and(...filters))
        .orderBy(desc(agentTasks.updatedAt), asc(agentTasks.id))
        .limit(options.limit)
        .offset(options.offset);
      const rows = records.map(({ task, workflowType }) => ({ ...task, type: workflowType ?? task.type }));
      if (rows.length === 0) return [];
      // Attach each task's latest run (status + time) so the task screen shows
      // execution at a glance — one extra query, latest-per-task resolved in JS.
      const runRows = await db
        .select({
          id: agentTaskRuns.id,
          taskId: agentTaskRuns.taskId,
          status: agentTaskRuns.status,
          createdAt: agentTaskRuns.createdAt,
          finishedAt: agentTaskRuns.finishedAt,
        })
        .from(agentTaskRuns)
        .where(and(eq(agentTaskRuns.companyId, companyId), inArray(agentTaskRuns.taskId, rows.map(r => r.id))))
        .orderBy(desc(agentTaskRuns.createdAt));
      const latest = new Map<string, { id: string; status: string; createdAt: Date; finishedAt: Date | null }>();
      for (const run of runRows) if (!latest.has(run.taskId)) latest.set(run.taskId, run);
      const runIds = [...latest.values()].map(run => run.id);
      const steps = runIds.length ? await db.select({ runId: agentTaskRunSteps.runId, status: agentTaskRunSteps.status })
        .from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.companyId, companyId), inArray(agentTaskRunSteps.runId, runIds))) : [];
      const progress = new Map<string, { completed: number; total: number }>();
      for (const step of steps) {
        const count = progress.get(step.runId) ?? { completed: 0, total: 0 };
        count.total++;
        if (step.status === "completed" || step.status === "skipped") count.completed++;
        progress.set(step.runId, count);
      }
      return rows.map(row => {
        const run = latest.get(row.id);
        return {
          ...row,
          lastRunProgress: run ? progress.get(run.id) ?? { completed: 0, total: 0 } : null,
          lastRunStatus: run?.status ?? null,
          lastRunAt: (run?.finishedAt ?? run?.createdAt) ?? null,
        };
      });
    },

    read: (companyId: string, id: string) => loadTask(db, companyId, id),

    unblockDependents: (companyId: string, completedTaskId: string) => unblockDependents(db, companyId, completedTaskId),

    async create(companyId: string, actor: AuthorizationActor, input: CreateAgentTaskInput) {
      const who = actorColumns(actor);
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const workflowType = await assertLinksInCompany(tx, companyId, { projectId: input.projectId, workflowDefinitionId: input.workflowDefinitionId, assigneeAgentId: input.assigneeAgentId });
        const [row] = await tx
          .insert(agentTasks)
          .values({
            companyId,
            title: input.title,
            type: workflowType ?? input.type,
            priority: input.priority,
            status: "draft",
            projectId: input.projectId ?? null,
            workflowDefinitionId: input.workflowDefinitionId ?? null,
            assigneeAgentId: input.assigneeAgentId ?? null,
            jiraKey: input.jiraKey ?? null,
            repo: input.repo ?? null,
            branch: input.branch ?? null,
            ownerUserId: input.ownerUserId ?? null,
            spec: input.spec ?? emptyAgentTaskSpec(),
            createdByAgentId: who.agentId,
            createdByUserId: who.userId,
            updatedByAgentId: who.agentId,
            updatedByUserId: who.userId,
          })
          .returning();
        if (!row) throw notFound("Task not found");
        const { publication } = await persistActivity(tx, {
          companyId,
          ...activityActor(actor),
          runId: actor.runId ?? null,
          action: "agent_task.created",
          entityType: "agent_task",
          entityId: row.id,
          details: { title: row.title, type: row.type, projectId: row.projectId, workflowDefinitionId: row.workflowDefinitionId },
        });
        return { row, publication };
      });
      publishActivity(result.publication);
      return result.row;
    },

    async update(companyId: string, actor: AuthorizationActor, id: string, input: UpdateAgentTaskInput) {
      const who = actorColumns(actor);
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const existing = await loadTask(tx, companyId, id);
        const workflowType = await assertLinksInCompany(tx, companyId, {
          projectId: input.projectId ?? undefined,
          workflowDefinitionId: input.workflowDefinitionId === undefined ? existing.workflowDefinitionId : input.workflowDefinitionId,
          assigneeAgentId: input.assigneeAgentId === undefined ? existing.assigneeAgentId : input.assigneeAgentId,
        });
        const [row] = await tx
          .update(agentTasks)
          .set({
            ...(input.title !== undefined ? { title: input.title } : {}),
            type: workflowType ?? input.type ?? existing.type,
            ...(input.priority !== undefined ? { priority: input.priority } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
            ...(input.workflowDefinitionId !== undefined ? { workflowDefinitionId: input.workflowDefinitionId } : {}),
            ...(input.assigneeAgentId !== undefined ? { assigneeAgentId: input.assigneeAgentId } : {}),
            ...(input.jiraKey !== undefined ? { jiraKey: input.jiraKey } : {}),
            ...(input.repo !== undefined ? { repo: input.repo } : {}),
            ...(input.branch !== undefined ? { branch: input.branch } : {}),
            ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}),
            ...(input.spec !== undefined ? { spec: input.spec } : {}),
            updatedByAgentId: who.agentId,
            updatedByUserId: who.userId,
            updatedAt: new Date(),
          })
          .where(and(eq(agentTasks.id, id), eq(agentTasks.companyId, companyId)))
          .returning();
        if (!row) throw notFound("Task not found");
        const { publication } = await persistActivity(tx, {
          companyId,
          ...activityActor(actor),
          runId: actor.runId ?? null,
          action: "agent_task.updated",
          entityType: "agent_task",
          entityId: row.id,
          details: { title: row.title, status: row.status, type: row.type, workflowDefinitionId: row.workflowDefinitionId },
        });
        return { row, publication };
      });
      publishActivity(result.publication);
      // Manually marking a task completed unblocks any tasks that depended on it.
      if (input.status === "completed") {
        await unblockDependents(db, companyId, id).catch(() => {});
      }
      return result.row;
    },
  };
}
