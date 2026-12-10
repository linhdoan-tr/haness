import { agentTaskScopeHash } from "./agent-task-scope.js";
import { persistedGateFailure } from "./agent-task-outcome.js";
import { and, desc, eq } from "drizzle-orm";
import { agentTasks, agentTaskRuns, agentTaskRunSteps, type Db } from "@paperclipai/db";
import { conflict, forbidden, notFound } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { canonicalWorkspaceHash, workspaceActorKey } from "./project-workspace-governance.js";
import { assertWorkspaceLiveAccess } from "./project-workspace-context.js";
import { persistActivity, publishActivity } from "./activity-log.js";
import { agentTaskService } from "./agent-tasks.js";

export function workspaceEvidenceHash(run: Pick<typeof agentTaskRuns.$inferSelect, "id" | "execution">, steps: Array<Pick<typeof agentTaskRunSteps.$inferSelect, "id" | "status" | "output" | "verification" | "evidence">>) {
  return canonicalWorkspaceHash({runId: run.id, contextHash: run.execution?.workspaceContext?.hash ?? null, steps: steps.map(step => ({id: step.id, status: step.status, output: step.output, verification: step.verification, evidence: step.evidence}))});
}
/** Called only after the project route has authorized a human maintainer. */
export async function reviewWorkspaceExecution(db: Db, companyId: string, projectId: string, runId: string, actor: AuthorizationActor, input: {evidenceHash: string; reason: string}) {
  if (actor.type !== "board") throw forbidden("Human review required");
  const result = await db.transaction(async transaction => {
    const tx = transaction as unknown as Db;
    const [run] = await tx.select().from(agentTaskRuns).where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.id, runId))).for("update");
    if (!run || run.execution?.task.projectId !== projectId || !run.execution.workspaceContext) throw notFound("Workspace execution not found");
    if (run.status !== "completed") throw conflict("EXECUTION_NOT_COMPLETE: review requires a successful run");
    const [task] = await tx.select().from(agentTasks).where(and(eq(agentTasks.companyId, companyId), eq(agentTasks.projectId, projectId), eq(agentTasks.id, run.taskId))).for("update");
    if (!task) throw notFound("Task not found");
    if(!run.execution.taskScopeHash || run.execution.taskScopeHash!==agentTaskScopeHash(task))throw conflict("EVIDENCE_STALE: task scope or acceptance criteria changed after admission");
    const [latest] = await tx.select({id: agentTaskRuns.id}).from(agentTaskRuns).where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.taskId, task.id))).orderBy(desc(agentTaskRuns.createdAt)).limit(1);
    if (latest?.id !== runId) throw conflict("EVIDENCE_STALE: a newer execution exists");
    await assertWorkspaceLiveAccess(tx, companyId, projectId, actor, run.execution.workspaceContext.manifest.versionId, run.execution.workspaceContext.authEpoch);
    const reviewer = workspaceActorKey(actor);
    const requester = run.createdByUserId ? `user:${run.createdByUserId}` : run.createdByAgentId ? `agent:${run.createdByAgentId}` : "local-board";
    if (run.execution.workspaceProfile?.config.hub?.separationOfDuties !== false && reviewer === requester) throw forbidden("SELF_APPROVAL_DENIED: another maintainer must review execution evidence");
    const steps = await tx.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.companyId, companyId), eq(agentTaskRunSteps.runId, runId))).orderBy(agentTaskRunSteps.stepOrder);
    if (workspaceEvidenceHash(run, steps) !== input.evidenceHash || steps.some(step => !["completed", "skipped"].includes(step.status) || !!persistedGateFailure(step))) throw conflict("EVIDENCE_CHANGED: review the current successful evidence");
    if (run.execution.completionReview) return {run, taskId: task.id, publication: null};
    const execution = {...run.execution, completionReview: {evidenceHash: input.evidenceHash, reviewedBy: reviewer, reviewedAt: new Date().toISOString(), reason: input.reason}};
    const [reviewed] = await tx.update(agentTaskRuns).set({execution, updatedAt: new Date()}).where(eq(agentTaskRuns.id, runId)).returning();
    await tx.update(agentTasks).set({status: "completed", revision: task.revision + 1, updatedByUserId: actor.userId ?? null, updatedAt: new Date()}).where(eq(agentTasks.id, task.id));
    const {publication} = await persistActivity(tx, {companyId, actorType: "user", actorId: reviewer, agentId: null, action: "project.execution_evidence_accepted", entityType: "project", entityId: projectId, details: {runId, taskId: task.id, evidenceHash: input.evidenceHash, reason: input.reason}});
    return {run: reviewed, taskId: task.id, publication};
  });
  if (result.publication) publishActivity(result.publication);
  await agentTaskService(db).unblockDependents(companyId, result.taskId);
  return result.run;
}
