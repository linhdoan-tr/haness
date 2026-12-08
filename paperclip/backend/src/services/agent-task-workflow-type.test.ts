import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import { createAgentTaskSchema, emptyAgentTaskSpec } from "@paperclipai/shared";
import { agentTaskService } from "./agent-tasks.js";
import type { AuthorizationActor } from "./authorization.js";

const activity = vi.hoisted(() => ({ persist: vi.fn(), publish: vi.fn() }));
vi.mock("./activity-log.js", () => ({ persistActivity: activity.persist, publishActivity: activity.publish }));

const workflowId = "10000000-0000-4000-8000-000000000001";
const task = {
  id: "20000000-0000-4000-8000-000000000001", companyId: "company", projectId: null,
  workflowDefinitionId: workflowId, title: "Deploy service", type: "Bug Fix", priority: "medium",
  status: "draft", spec: emptyAgentTaskSpec(),
};
const actor = { type: "board", userId: "user" } as AuthorizationActor;

function database(results: unknown[][]) {
  const insert = vi.fn();
  const update = vi.fn();
  const db = {
    transaction: async (callback: (transaction: unknown) => unknown) => callback(db),
    select: () => {
      const rows = results.shift() ?? [];
      let joined = false;
      const query = {
        from: () => query, where: () => query, orderBy: () => query, limit: () => query, offset: () => query, for: () => query,
        leftJoin: () => { joined = true; return query; },
        then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(rows.map(row => {
          const projection = row as { task?: unknown };
          return !joined && projection.task ? projection.task : row;
        })).then(resolve),
      };
      return query;
    },
    insert: () => ({ values: (values: Record<string, unknown>) => { insert(values); return { returning: async () => [{ ...task, ...values }] }; } }),
    update: () => ({ set: (values: Record<string, unknown>) => { update(values); return { where: () => ({ returning: async () => [{ ...task, ...values }] }) }; } }),
  };
  return { db: db as unknown as Db, insert, update };
}

describe("agent task and workflow type consistency", () => {
  beforeEach(() => { vi.clearAllMocks(); activity.persist.mockResolvedValue({ publication: null }); });

  it("takes the workflow's type on creation even when a client submits a different type", async () => {
    const { db, insert } = database([[{ id: workflowId, taskType: "Deployment" }]]);
    const result = await agentTaskService(db).create("company", actor, createAgentTaskSchema.parse({ title: task.title, type: "Bug Fix", workflowDefinitionId: workflowId }));
    expect(result.type).toBe("Deployment");
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ type: "Deployment", workflowDefinitionId: workflowId }));
    expect(activity.persist.mock.calls[0][1].details.type).toBe("Deployment");
  });

  it("does not allow a type-only update to contradict the existing workflow", async () => {
    const { db } = database([[{ task, workflowType: "Deployment" }], [{ id: workflowId, taskType: "Deployment" }]]);
    const result = await agentTaskService(db).update("company", actor, task.id, { type: "Bug Fix" });
    expect(result.type).toBe("Deployment");
  });

  it("synchronizes the type when switching workflows", async () => {
    const nextId = "10000000-0000-4000-8000-000000000002";
    const { db } = database([[{ task, workflowType: "Deployment" }], [{ id: nextId, taskType: "Security Fix" }]]);
    const result = await agentTaskService(db).update("company", actor, task.id, { workflowDefinitionId: nextId, type: "Deployment" });
    expect(result.type).toBe("Security Fix");
    expect(result.workflowDefinitionId).toBe(nextId);
  });

  it("allows an independent type after unlinking a workflow", async () => {
    const { db } = database([[{ task, workflowType: "Deployment" }]]);
    const result = await agentTaskService(db).update("company", actor, task.id, { workflowDefinitionId: null, type: "Investigation" });
    expect(result.type).toBe("Investigation");
    expect(result.workflowDefinitionId).toBeNull();
  });

  it("reads the current workflow type for legacy tasks with stale stored types", async () => {
    const { db } = database([[{ task, workflowType: "Deployment" }]]);
    expect((await agentTaskService(db).read("company", task.id)).type).toBe("Deployment");
  });

  it("lists the current workflow type without a per-task workflow query", async () => {
    const { db } = database([[{ task, workflowType: "Deployment" }], []]);
    const result = await agentTaskService(db).list("company", { limit: 100, offset: 0 });
    expect(result[0].type).toBe("Deployment");
    expect(result[0].lastRunStatus).toBeNull();
  });

  it("reports only the latest run's completed and skipped steps", async () => {
    const { db } = database([[{ task, workflowType: "Deployment" }], [
      { id: "latest", taskId: task.id, status: "failed", createdAt: new Date(), finishedAt: null },
      { id: "older", taskId: task.id, status: "completed", createdAt: new Date(0), finishedAt: new Date(0) },
    ], [
      { runId: "latest", status: "completed" }, { runId: "latest", status: "skipped" },
      { runId: "latest", status: "failed" }, { runId: "latest", status: "pending" },
    ]]);
    const result = await agentTaskService(db).list("company", { limit: 100, offset: 0 });
    expect(result[0]).toMatchObject({ lastRunStatus: "failed", lastRunProgress: { completed: 2, total: 4 } });
  });

  it("preserves the manual type of an unlinked task", async () => {
    const { db } = database([[{ task: { ...task, workflowDefinitionId: null, type: "Team-specific validation" }, workflowType: null }]]);
    expect((await agentTaskService(db).read("company", task.id)).type).toBe("Team-specific validation");
  });

  it("rejects workflows that cannot be found in the task's company", async () => {
    const { db, insert } = database([[]]);
    await expect(agentTaskService(db).create("company", actor, createAgentTaskSchema.parse({ title: task.title, type: "Bug Fix", workflowDefinitionId: workflowId }))).rejects.toThrow("Workflow not found in this company");
    expect(insert).not.toHaveBeenCalled();
  });
});
