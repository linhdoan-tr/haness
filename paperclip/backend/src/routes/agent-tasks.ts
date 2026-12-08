import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { agentTasks, agentTaskRuns, agentTaskRunSteps, type Db } from "@paperclipai/db";
import {
  approveAgentTaskRunSchema,
  resumeAgentTaskRunSchema,
  createAgentTaskSchema,
  listAgentTasksSchema,
  updateAgentTaskSchema,
  startAgentTaskRunSchema,
  listAgentTaskRunsSchema,
} from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { notFound } from "../errors.js";
import { assertBoard, assertCompanyAccess, hasCompanyAccess } from "./authz.js";
import { agentTaskService } from "../services/agent-tasks.js";
import { agentTaskExecutor, type AgentTaskExecutorDeps } from "../services/agent-task-executor.js";

export function agentTaskRoutes(db: Db, deps: AgentTaskExecutorDeps = {}) {
  const router = Router();
  const service = agentTaskService(db);
  const executor = agentTaskExecutor(db, deps);

  router.get("/companies/:companyId/agent-tasks", async (req, res) => {
    const companyId = z.string().guid().parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    res.json(await service.list(companyId, listAgentTasksSchema.parse(req.query)));
  });

  router.post("/companies/:companyId/agent-tasks", validate(createAgentTaskSchema), async (req, res) => {
    const companyId = z.string().guid().parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    res.status(201).json(await service.create(companyId, req.actor, req.body));
  });

  router.all(["/agent-tasks/:id", "/agent-tasks/:id/runs"], async (req, res, next) => {
    const id = z.string().guid().parse(req.params.id);
    const [row] = await db.select({ companyId: agentTasks.companyId }).from(agentTasks).where(eq(agentTasks.id, id));
    if (!row || !hasCompanyAccess(req, row.companyId)) throw notFound("Task not found");
    assertCompanyAccess(req, row.companyId);
    res.locals.agentTaskCompanyId = row.companyId;
    next();
  });

  router.get("/agent-tasks/:id", async (req, res) => {
    res.json(await service.read(res.locals.agentTaskCompanyId as string, req.params.id as string));
  });

  router.patch("/agent-tasks/:id", validate(updateAgentTaskSchema), async (req, res) => {
    res.json(await service.update(res.locals.agentTaskCompanyId as string, req.actor, req.params.id as string, req.body));
  });

  // --- Execution: real runs of a task against its workflow ---

  router.get("/agent-tasks/:id/runs", async (req, res) => {
    res.json(
      await executor.list(
        res.locals.agentTaskCompanyId as string,
        req.params.id as string,
        listAgentTaskRunsSchema.parse(req.query),
      ),
    );
  });

  router.post("/agent-tasks/:id/runs", validate(startAgentTaskRunSchema), async (req, res) => {
    res.status(201).json(
      await executor.start(
        res.locals.agentTaskCompanyId as string,
        req.actor,
        req.params.id as string,
        req.body,
      ),
    );
  });

  router.all(["/agent-task-runs/:id", "/agent-task-runs/:id/approve", "/agent-task-runs/:id/reject", "/agent-task-runs/:id/resume", "/agent-task-runs/:id/steps/:stepId/artifacts/:index"], async (req, res, next) => {
    const id = z.string().guid().parse(req.params.id);
    const [row] = await db.select({ companyId: agentTaskRuns.companyId }).from(agentTaskRuns).where(eq(agentTaskRuns.id, id));
    if (!row || !hasCompanyAccess(req, row.companyId)) throw notFound("Run not found");
    assertCompanyAccess(req, row.companyId);
    res.locals.agentTaskRunCompanyId = row.companyId;
    next();
  });

  router.get("/agent-task-runs/:id", async (req, res) => {
    res.json(await executor.get(res.locals.agentTaskRunCompanyId as string, req.params.id as string));
  });

  // Human approval gate for agent-proposed tasks: approve creates them, reject discards them.
  router.post("/agent-task-runs/:id/approve", validate(approveAgentTaskRunSchema), async (req, res) => {
    assertBoard(req);
    res.json(await executor.approve(res.locals.agentTaskRunCompanyId as string, req.actor, req.params.id as string, req.body));
  });

  router.post("/agent-task-runs/:id/reject", async (req, res) => {
    assertBoard(req);
    res.json(await executor.reject(res.locals.agentTaskRunCompanyId as string, req.actor, req.params.id as string));
  });

  router.post("/agent-task-runs/:id/resume", validate(resumeAgentTaskRunSchema), async (req,res) => {
    assertBoard(req);
    res.json(await executor.resume(res.locals.agentTaskRunCompanyId as string, req.actor, req.params.id as string, req.body));
  });

  router.get("/agent-task-runs/:id/steps/:stepId/artifacts/:index", async(req,res)=>{
    const companyId=res.locals.agentTaskRunCompanyId as string;
    const [step]=await db.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.id,z.string().uuid().parse(req.params.stepId)),eq(agentTaskRunSteps.runId,req.params.id as string),eq(agentTaskRunSteps.companyId,companyId)));
    const artifact=step?.evidence?.artifacts?.[z.coerce.number().int().min(0).max(99).parse(req.params.index)];
    if(!artifact?.objectKey||!deps.storage) throw notFound("Stored artifact not found");
    const object=await deps.storage.getObject(companyId,artifact.objectKey);
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of object.stream){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>20*1024*1024)throw new Error("Artifact exceeds size limit");chunks.push(bytes);}
    const body=Buffer.concat(chunks);
    if(createHash("sha256").update(body).digest("hex")!==artifact.sha256)throw new Error("Artifact integrity check failed");
    res.attachment(artifact.name.split(/[\\/]/).pop()||"artifact").type("application/octet-stream").send(body);
  });
  return router;
}
