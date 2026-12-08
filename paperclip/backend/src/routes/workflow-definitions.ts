import { Router } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { type Db, workflowDefinitions } from "@paperclipai/db";
import {
  createWorkflowDefinitionSchema,
  listWorkflowDefinitionsSchema,
  publishWorkflowDefinitionSchema,
  updateWorkflowDefinitionSchema,
  importWorkflowsSchema,
} from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { notFound } from "../errors.js";
import { assertBoard, assertCompanyAccess, hasCompanyAccess } from "./authz.js";
import { workflowDefinitionService } from "../services/workflow-definitions.js";

export function workflowDefinitionRoutes(db: Db) {
  const router = Router();
  const service = workflowDefinitionService(db);

  router.post("/companies/:companyId/workflow-definitions/import", validate(importWorkflowsSchema), async (req, res) => {
    const companyId = z.string().guid().parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    assertBoard(req);
    res.status(201).json(await service.importBundle(companyId, req.actor, req.body));
  });

  router.get("/companies/:companyId/workflow-definitions", async (req, res) => {
    const companyId = z.string().guid().parse(req.params.companyId);
    assertCompanyAccess(req, companyId);
    res.json(await service.list(companyId, listWorkflowDefinitionsSchema.parse(req.query)));
  });

  router.post(
    "/companies/:companyId/workflow-definitions",
    validate(createWorkflowDefinitionSchema),
    async (req, res) => {
      const companyId = z.string().guid().parse(req.params.companyId);
      assertCompanyAccess(req, companyId);
      res.status(201).json(await service.create(companyId, req.actor, req.body));
    },
  );

  // Resolve and authorize the owning company for any single-workflow route.
  router.all(
    ["/workflow-definitions/:id", "/workflow-definitions/:id/versions", "/workflow-definitions/:id/publish"],
    async (req, res, next) => {
      const id = z.string().guid().parse(req.params.id);
      const [row] = await db
        .select({ companyId: workflowDefinitions.companyId })
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.id, id));
      if (!row || !hasCompanyAccess(req, row.companyId)) throw notFound("Workflow not found");
      assertCompanyAccess(req, row.companyId);
      res.locals.workflowCompanyId = row.companyId;
      next();
    },
  );

  router.get("/workflow-definitions/:id", async (req, res) => {
    res.json(await service.read(res.locals.workflowCompanyId as string, req.params.id as string));
  });

  router.patch("/workflow-definitions/:id", validate(updateWorkflowDefinitionSchema), async (req, res) => {
    res.json(
      await service.update(res.locals.workflowCompanyId as string, req.actor, req.params.id as string, req.body),
    );
  });

  router.get("/workflow-definitions/:id/versions", async (req, res) => {
    res.json(await service.listVersions(res.locals.workflowCompanyId as string, req.params.id as string));
  });

  router.post(
    "/workflow-definitions/:id/publish",
    validate(publishWorkflowDefinitionSchema),
    async (req, res) => {
      res
        .status(201)
        .json(
          await service.publish(
            res.locals.workflowCompanyId as string,
            req.actor,
            req.params.id as string,
            req.body,
          ),
        );
    },
  );

  return router;
}
