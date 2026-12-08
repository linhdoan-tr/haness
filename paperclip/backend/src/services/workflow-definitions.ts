import { and, asc, desc, eq } from "drizzle-orm";
import { type Db, workflowDefinitions, workflowDefinitionVersions, companies, agents } from "@paperclipai/db";
import type {
  CreateWorkflowDefinitionInput,
  PublishWorkflowDefinitionInput,
  UpdateWorkflowDefinitionInput,
  WorkflowDefinitionSnapshotV1,
  WorkflowDefinitionStatus,
  ImportWorkflowsInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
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
    async importBundle(companyId: string, actor: AuthorizationActor, input: ImportWorkflowsInput) {
      const who = actorColumns(actor);
      const roles = new Set(input.bundle.workflows.flatMap(workflow => workflow.graph.nodes.map(node => node.role).filter(Boolean)));
      for (const role of Object.keys(input.bindings)) if (!roles.has(role)) throw unprocessable(`Unknown role binding: ${role}`);
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [company] = await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
        if (!company) throw notFound("Company not found");
        const existing = await tx.select({ name: workflowDefinitions.name }).from(workflowDefinitions).where(eq(workflowDefinitions.companyId, companyId));
        const names = new Set(existing.map(workflow => workflow.name.trim().toLowerCase()));
        for (const workflow of input.bundle.workflows) if (names.has(workflow.name.toLowerCase())) throw conflict(`Workflow already exists: ${workflow.name}. Rename it in the import preview or deselect it.`);
        const companyAgents = await tx.select({ id: agents.id, status: agents.status }).from(agents).where(eq(agents.companyId, companyId));
        for (const id of Object.values(input.bindings)) if (!companyAgents.some(agent => agent.id === id && !["terminated", "pending_approval"].includes(agent.status))) throw unprocessable("An assigned agent is unavailable in this company.");
        const imported: Array<{ row: typeof workflowDefinitions.$inferSelect; publication: Awaited<ReturnType<typeof persistActivity>>["publication"] }> = [];
        for (const workflow of input.bundle.workflows) {
          const graph = { ...workflow.graph, nodes: workflow.graph.nodes.map(node => ({ ...node, agentId: input.bindings[node.role] ?? null })) };
          const [row] = await tx.insert(workflowDefinitions).values({ companyId, name: workflow.name, taskType: workflow.taskType, description: workflow.description ?? null, graph, status: "draft", version: "1.0", createdByAgentId: who.agentId, createdByUserId: who.userId, updatedByAgentId: who.agentId, updatedByUserId: who.userId }).returning();
          if (!row) throw notFound("Imported workflow not found");
          const { publication } = await persistActivity(tx, { companyId, ...activityActor(actor), runId: actor.runId ?? null, action: "workflow_definition.imported", entityType: "workflow_definition", entityId: row.id, details: { key: workflow.key, name: row.name, taskType: row.taskType, formatVersion: input.bundle.version } });
          imported.push({ row, publication });
        }
        return imported;
      });
      for (const entry of result) publishActivity(entry.publication);
      return { workflows: result.map(entry => entry.row), warnings: [...roles].filter(role => !input.bindings[role]).map(role => `Role ${role} is unbound. Assign an agent in the designer before core-engine execution; BMAD injection requires the bound agent's BMAD role.`) };
    },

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
