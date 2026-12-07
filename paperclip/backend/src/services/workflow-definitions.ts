import { and, asc, desc, eq } from "drizzle-orm";
import { type Db, workflowDefinitions, workflowDefinitionVersions } from "@paperclipai/db";
import type {
  CreateWorkflowDefinitionInput,
  PublishWorkflowDefinitionInput,
  UpdateWorkflowDefinitionInput,
  WorkflowDefinitionSnapshotV1,
  WorkflowDefinitionStatus,
} from "@paperclipai/shared";
import { conflict, notFound } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { persistActivity, publishActivity } from "./activity-log.js";

function nextVersion(version: string): string {
  const [major, minor] = version.split(".").map(part => Number.parseInt(part, 10));
  const safeMajor = Number.isFinite(major) ? major : 1;
  const safeMinor = Number.isFinite(minor) ? minor : 0;
  return `${safeMajor}.${safeMinor + 1}`;
}

async function loadWorkflow(db: Db, companyId: string, id: string) {
  const [row] = await db
    .select()
    .from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.companyId, companyId), eq(workflowDefinitions.id, id)));
  if (!row) throw notFound("Workflow not found");
  return row;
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

export function workflowDefinitionService(db: Db) {
  return {
    list(
      companyId: string,
      options: { limit: number; offset: number; status?: WorkflowDefinitionStatus },
    ) {
      const filters = [eq(workflowDefinitions.companyId, companyId)];
      if (options.status) filters.push(eq(workflowDefinitions.status, options.status));
      return db
        .select()
        .from(workflowDefinitions)
        .where(and(...filters))
        .orderBy(desc(workflowDefinitions.updatedAt), asc(workflowDefinitions.id))
        .limit(options.limit)
        .offset(options.offset);
    },

    read: (companyId: string, id: string) => loadWorkflow(db, companyId, id),

    listVersions: (companyId: string, id: string) =>
      db
        .select()
        .from(workflowDefinitionVersions)
        .where(
          and(
            eq(workflowDefinitionVersions.companyId, companyId),
            eq(workflowDefinitionVersions.workflowId, id),
          ),
        )
        .orderBy(desc(workflowDefinitionVersions.createdAt)),

    async create(companyId: string, actor: AuthorizationActor, input: CreateWorkflowDefinitionInput) {
      const who = actorColumns(actor);
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [row] = await tx
          .insert(workflowDefinitions)
          .values({
            companyId,
            name: input.name,
            taskType: input.taskType,
            description: input.description ?? null,
            graph: input.graph,
            status: "draft",
            version: "1.0",
            createdByAgentId: who.agentId,
            createdByUserId: who.userId,
            updatedByAgentId: who.agentId,
            updatedByUserId: who.userId,
          })
          .returning();
        if (!row) throw notFound("Workflow not found");
        const { publication } = await persistActivity(tx, {
          companyId,
          ...activityActor(actor),
          runId: actor.runId ?? null,
          action: "workflow_definition.created",
          entityType: "workflow_definition",
          entityId: row.id,
          details: { name: row.name, taskType: row.taskType },
        });
        return { row, publication };
      });
      publishActivity(result.publication);
      return result.row;
    },

    async update(
      companyId: string,
      actor: AuthorizationActor,
      id: string,
      input: UpdateWorkflowDefinitionInput,
    ) {
      const who = actorColumns(actor);
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const existing = await loadWorkflow(tx, companyId, id);
        if (existing.status === "published" && (input.graph !== undefined || input.name !== undefined || input.taskType !== undefined)) {
          throw conflict("Published workflow is read-only; create a new draft before editing");
        }
        const [row] = await tx
          .update(workflowDefinitions)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.taskType !== undefined ? { taskType: input.taskType } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.graph !== undefined ? { graph: input.graph } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            updatedByAgentId: who.agentId,
            updatedByUserId: who.userId,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowDefinitions.id, id), eq(workflowDefinitions.companyId, companyId)))
          .returning();
        if (!row) throw notFound("Workflow not found");
        const { publication } = await persistActivity(tx, {
          companyId,
          ...activityActor(actor),
          runId: actor.runId ?? null,
          action: "workflow_definition.updated",
          entityType: "workflow_definition",
          entityId: row.id,
          details: { name: row.name, status: row.status },
        });
        return { row, publication };
      });
      publishActivity(result.publication);
      return result.row;
    },

    async publish(
      companyId: string,
      actor: AuthorizationActor,
      id: string,
      input: PublishWorkflowDefinitionInput,
    ) {
      const who = actorColumns(actor);
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const existing = await loadWorkflow(tx, companyId, id);
        const version = input.version ?? existing.version;
        const snapshot: WorkflowDefinitionSnapshotV1 = {
          name: existing.name,
          taskType: existing.taskType,
          description: existing.description,
          graph: existing.graph,
        };
        const [duplicate] = await tx
          .select({ id: workflowDefinitionVersions.id })
          .from(workflowDefinitionVersions)
          .where(
            and(
              eq(workflowDefinitionVersions.workflowId, id),
              eq(workflowDefinitionVersions.version, version),
            ),
          );
        if (duplicate) throw conflict(`Version ${version} is already published`);
        const [versionRow] = await tx
          .insert(workflowDefinitionVersions)
          .values({
            companyId,
            workflowId: id,
            version,
            snapshot,
            releaseNote: input.releaseNote ?? null,
            createdByAgentId: who.agentId,
            createdByUserId: who.userId,
          })
          .returning();
        const [row] = await tx
          .update(workflowDefinitions)
          .set({
            status: "published",
            version,
            updatedByAgentId: who.agentId,
            updatedByUserId: who.userId,
            updatedAt: new Date(),
          })
          .where(and(eq(workflowDefinitions.id, id), eq(workflowDefinitions.companyId, companyId)))
          .returning();
        if (!row || !versionRow) throw notFound("Workflow not found");
        const { publication } = await persistActivity(tx, {
          companyId,
          ...activityActor(actor),
          runId: actor.runId ?? null,
          action: "workflow_definition.published",
          entityType: "workflow_definition",
          entityId: row.id,
          details: { name: row.name, version },
        });
        return { row, versionRow, publication };
      });
      publishActivity(result.publication);
      return { workflow: result.row, version: result.versionRow };
    },
  };
}
