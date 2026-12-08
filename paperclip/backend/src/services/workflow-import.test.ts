import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import { importWorkflowsSchema } from "@paperclipai/shared";
const { tables, publish } = vi.hoisted(() => ({ tables: { companies: { id: "company-id" }, agents: { id: "agent-id", companyId: "agent-company", status: "agent-status" }, workflowDefinitions: { id: "workflow-id", companyId: "workflow-company", name: "workflow-name" }, workflowDefinitionVersions: {} }, publish: vi.fn() }));
vi.mock("@paperclipai/db", () => tables);
vi.mock("./activity-log.js", () => ({ persistActivity: vi.fn(async (_tx: unknown, publication: unknown) => ({ publication })), publishActivity: publish }));
import { workflowDefinitionService } from "./workflow-definitions.js";
const pack = JSON.parse(readFileSync(new URL("../../../frontend/public/workflow-templates/sdlc/all-workflows.json", import.meta.url), "utf8"));
const user = { type: "board", source: "session", userId: "user" } as const;
const agentId = "d9428888-122b-41e1-b85c-61cd3cbb3210";
function fixture(existing: Array<Record<string, unknown>> = [], localAgents: Array<{ id: string; status: string }> = [], failName?: string) {
  let rows = [...existing];
  const db = { transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
    const pending = [...rows];
    const tx = {
      select: () => ({ from: (table: unknown) => {
        const result = table === tables.companies ? [{ id: "company" }] : table === tables.agents ? localAgents : pending;
        const query = { where: () => query, for: async () => result, then: (resolve: (result: unknown) => unknown) => Promise.resolve(result).then(resolve) }; return query;
      } }),
      insert: () => ({ values: (value: Record<string, unknown>) => ({ returning: async () => {
        if (value.name === failName) throw new Error("insert failed");
        const row = { id: `id-${pending.length}`, ...value }; pending.push(row); return [row];
      } }) }),
    };
    const result = await callback(tx); rows = pending; return result;
  } };
  return { db: db as unknown as Db, rows: () => rows };
}
afterEach(() => vi.clearAllMocks());
describe("workflow bundle transaction", () => {
  it("creates drafts with local agent bindings and publishes audit only after commit", async () => {
    const input = importWorkflowsSchema.parse({ bundle: { ...pack, workflows: pack.workflows.slice(0, 2) }, bindings: { BA: agentId } });
    const f = fixture([], [{ id: agentId, status: "idle" }]);
    const result = await workflowDefinitionService(f.db).importBundle("company", user, input);
    expect(result.workflows).toHaveLength(2); expect(f.rows()).toHaveLength(2); expect(publish).toHaveBeenCalledTimes(2);
    expect(result.workflows.every(row => row.companyId === "company" && row.status === "draft")).toBe(true);
    expect(result.workflows[0]!.graph.nodes.find(node => node.role === "BA")?.agentId).toBe(agentId);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
  it("rolls back all drafts and emits no publication when a later insert fails", async () => {
    const input = importWorkflowsSchema.parse({ bundle: { ...pack, workflows: pack.workflows.slice(0, 2) } });
    const f = fixture([], [], input.bundle.workflows[1]!.name);
    await expect(workflowDefinitionService(f.db).importBundle("company", user, input)).rejects.toThrow("insert failed");
    expect(f.rows()).toEqual([]); expect(publish).not.toHaveBeenCalled();
  });
  it("rejects unavailable or foreign agent IDs without creating records", async () => {
    const input = importWorkflowsSchema.parse({ bundle: { ...pack, workflows: [pack.workflows[0]] }, bindings: { BA: agentId } });
    const f = fixture();
    await expect(workflowDefinitionService(f.db).importBundle("company", user, input)).rejects.toThrow("unavailable in this company");
    expect(f.rows()).toEqual([]); expect(publish).not.toHaveBeenCalled();
  });
  it("refuses duplicate names instead of overwriting existing workflows", async () => {
    const input = importWorkflowsSchema.parse({ bundle: { ...pack, workflows: [pack.workflows[0]] } });
    const original = { id: "old", name: input.bundle.workflows[0]!.name.toUpperCase(), status: "published" };
    const f = fixture([original]);
    await expect(workflowDefinitionService(f.db).importBundle("company", user, input)).rejects.toThrow("already exists");
    expect(f.rows()).toEqual([original]); expect(publish).not.toHaveBeenCalled();
  });
});
