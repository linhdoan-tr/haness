import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
const mocks = vi.hoisted(() => ({
  svc: { list: vi.fn(), create: vi.fn(), get: vi.fn(), update: vi.fn(), remove: vi.fn(), reindex: vi.fn(), search: vi.fn() },
  access: vi.fn(), actor: vi.fn(), log: vi.fn(),
}));
vi.mock("../services/rag/service.js", () => ({ knowledgeService: () => mocks.svc }));
vi.mock("../services/activity-log.js", () => ({ logActivity: mocks.log }));
vi.mock("./authz.js", () => ({
  assertCompanyAccess: mocks.access, assertBoardOrAgent: mocks.actor,
  getActorInfo: () => ({ actorType: "user", actorId: "operator", agentId: null, runId: null, agentApiKeyId: null }),
}));
import { ragRoutes } from "./rag.js";
import type { Db } from "@paperclipai/db";
function app() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { actor: { type: "board", userId: "operator" } }); next(); });
  app.use(ragRoutes({} as Db));
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(err.status ?? 500).json({ error: err.message }); });
  return app;
}
const base = "/companies/company-a/knowledge";
beforeEach(() => { vi.resetAllMocks(); mocks.log.mockResolvedValue(undefined); });
afterEach(() => { vi.clearAllMocks(); });
describe("Knowledge Hub API", () => {
  it("audits successful document creation without copying document contents into logs", async () => {
    mocks.svc.create.mockResolvedValue({ id: "doc-a", title: "Policy" });
    await request(app()).post(base).send({ title: "Policy", body: "Private text", source: "upload", tags: [" Security "] }).expect(201);
    expect(mocks.access).toHaveBeenCalledWith(expect.anything(), "company-a");
    expect(mocks.actor).toHaveBeenCalledOnce();
    expect(mocks.svc.create).toHaveBeenCalledWith("company-a", expect.objectContaining({ body: "Private text", tags: ["Security"] }), "operator");
    expect(mocks.log).toHaveBeenCalledWith({}, expect.objectContaining({ companyId: "company-a", entityId: "doc-a", entityType: "knowledge_document", action: "knowledge.created" }));
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain("Private text");
  });
  it("preserves the document folder when updating metadata", async () => {
    mocks.svc.update.mockResolvedValue({ id: "doc-a" });
    await request(app()).put(`${base}/doc-a`).send({ body: "Updated", folderId: "folder-a", tags: [] }).expect(200);
    expect(mocks.svc.update).toHaveBeenCalledWith("company-a", "doc-a", expect.objectContaining({ folderId: "folder-a" }), "operator");
    expect(mocks.log).toHaveBeenCalledWith({}, expect.objectContaining({ action: "knowledge.updated" }));
  });
  it("does not mutate data when the company guard denies access", async () => {
    mocks.access.mockImplementation(() => { throw Object.assign(new Error("forbidden"), { status: 403 }); });
    await request(app()).post(base).send({ body: "hello" }).expect(403);
    expect(mocks.svc.create).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });
  it("does not mutate data when the actor guard denies access", async () => {
    mocks.actor.mockImplementation(() => { throw Object.assign(new Error("forbidden"), { status: 403 }); });
    await request(app()).delete(`${base}/doc-a`).expect(403);
    expect(mocks.svc.remove).not.toHaveBeenCalled();
  });
  it("does not log successful deletion or reindexing for a missing document", async () => {
    mocks.svc.remove.mockResolvedValue(false); mocks.svc.reindex.mockResolvedValue(false);
    await request(app()).delete(`${base}/missing`).expect(404);
    await request(app()).post(`${base}/missing/reindex`).send({}).expect(404);
    expect(mocks.log).not.toHaveBeenCalled();
  });
  it("audits deletion and reindex requests", async () => {
    mocks.svc.remove.mockResolvedValue(true); mocks.svc.reindex.mockResolvedValue(true);
    await request(app()).post(`${base}/doc-a/reindex`).send({}).expect(202);
    await request(app()).delete(`${base}/doc-a`).expect(200);
    expect(mocks.log.mock.calls.map(call => call[1].action)).toEqual(["knowledge.reindex_requested", "knowledge.deleted"]);
  });
  it.each([0, 21, 1.5, "8", null])("rejects invalid topK %s before calling the retrieval service", async topK => {
    await request(app()).post(`${base}/search`).send({ query: "Policy", topK }).expect(400);
    expect(mocks.svc.search).not.toHaveBeenCalled();
  });
  it("searches the selected company with a valid bounded query", async () => {
    mocks.svc.search.mockResolvedValue([{ documentId: "doc-a", score: 0.9 }]);
    const response = await request(app()).post(`${base}/search`).send({ query: " Policy ", topK: 8 }).expect(200);
    expect(mocks.svc.search).toHaveBeenCalledWith("company-a", "Policy", 8, undefined);
    expect(response.body.count).toBe(1);
  });
  it("rejects empty documents", async () => {
    await request(app()).post(base).send({ body: "  " }).expect(400);
    expect(mocks.svc.create).not.toHaveBeenCalled();
  });
});
