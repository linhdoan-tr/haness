import { reviewWorkspaceExecution } from "../services/project-workspace-review.js";
import { workspaceExecutionReviewSchema } from "@paperclipai/shared";
import type { Request, Response, Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { activityLog, agentTasks, agentTaskRuns, projectWorkspaceProfiles, projectWorkspaceProfileVersions, projectWorkspaceSecurity, type Db } from "@paperclipai/db";
import { workspaceChangeRequestSchema, workspaceContextPreviewSchema, workspaceReviewSchema, workspaceRollbackSchema, workspaceRevocationSchema } from "@paperclipai/shared";
import { validate } from "../middleware/validate.js";
import { projectWorkspaceGovernance } from "../services/project-workspace-governance.js";
import { createWorkspaceContextPreview, workspaceHubCapabilities } from "../services/project-workspace-context.js";

type ProjectScope = {id: string; companyId: string};
interface HubGuards {
  read: (req: Request, res: Response) => Promise<ProjectScope | null | undefined>;
  write: (req: Request, res: Response, project: ProjectScope) => Promise<boolean>;
  manage: (req: Request, res: Response, project: ProjectScope) => Promise<boolean>;
}

/** Register on the project router so native URL-key normalization and authentication apply. */
export function registerProjectWorkspaceHubRoutes(router: Router, db: Db, guards: HubGuards) {
  const governance = projectWorkspaceGovernance(db);
  router.post("/projects/:id/executions/:runId/review", validate(workspaceExecutionReviewSchema), async (req,res)=>{
    const project=await guards.read(req,res);if(!project||!await guards.manage(req,res,project))return;
    res.json(await reviewWorkspaceExecution(db,project.companyId,project.id,req.params.runId as string,req.actor,req.body));
  });
  router.get("/projects/:id/workspace-hub", async (req, res) => {
    const project = await guards.read(req, res); if (!project) return;
    const [tasks, profiles, security, runs, activity] = await Promise.all([
      db.select({id: agentTasks.id, title: agentTasks.title, status: agentTasks.status, priority: agentTasks.priority, updatedAt: agentTasks.updatedAt}).from(agentTasks).where(and(eq(agentTasks.companyId, project.companyId), eq(agentTasks.projectId, project.id))).orderBy(desc(agentTasks.updatedAt)).limit(200),
      db.select({id: projectWorkspaceProfiles.id, currentPublishedVersion: projectWorkspaceProfiles.currentPublishedVersion, draftRevision: projectWorkspaceProfiles.draftRevision, isPrimary: projectWorkspaceProfiles.isPrimary,publishedVersionId:projectWorkspaceProfileVersions.id}).from(projectWorkspaceProfiles).leftJoin(projectWorkspaceProfileVersions,and(eq(projectWorkspaceProfileVersions.profileId,projectWorkspaceProfiles.id),eq(projectWorkspaceProfileVersions.version,projectWorkspaceProfiles.currentPublishedVersion))).where(and(eq(projectWorkspaceProfiles.companyId, project.companyId), eq(projectWorkspaceProfiles.projectId, project.id))),
      db.select().from(projectWorkspaceSecurity).where(and(eq(projectWorkspaceSecurity.companyId, project.companyId), eq(projectWorkspaceSecurity.projectId, project.id))),
      db.select({id: agentTaskRuns.id, taskId: agentTasks.id, title: agentTasks.title, status: agentTaskRuns.status, error: agentTaskRuns.error, startedAt: agentTaskRuns.startedAt, finishedAt: agentTaskRuns.finishedAt, createdAt: agentTaskRuns.createdAt}).from(agentTaskRuns).innerJoin(agentTasks, and(eq(agentTasks.id, agentTaskRuns.taskId), eq(agentTasks.companyId, agentTaskRuns.companyId))).where(and(eq(agentTaskRuns.companyId, project.companyId), eq(agentTasks.projectId, project.id))).orderBy(desc(agentTaskRuns.createdAt)).limit(50),
      db.select({id: activityLog.id, action: activityLog.action, actorId: activityLog.actorId, actorType: activityLog.actorType, createdAt: activityLog.createdAt}).from(activityLog).where(and(eq(activityLog.companyId, project.companyId), eq(activityLog.entityType, "project"), eq(activityLog.entityId, project.id))).orderBy(desc(activityLog.createdAt)).limit(50),
    ]);
    res.json({projectId: project.id, capabilities: workspaceHubCapabilities, profiles, tasks, runs, activity, authEpoch: security[0]?.authEpoch ?? 1, revokedVersionIds: security[0]?.revokedVersionIds ?? [], limits: {tasks: 200, runs: 50, activity: 50}, observedAt: new Date().toISOString()});
  });
  router.post("/projects/:id/context-previews", validate(workspaceContextPreviewSchema), async (req, res) => {
    const project = await guards.read(req, res); if (!project) return;
    res.status(201).json(await createWorkspaceContextPreview(db, project.companyId, project.id, req.actor, req.body));
  });
  router.get("/projects/:id/workspace-profiles/:profileId/changes", async (req, res) => {
    const project = await guards.read(req, res); if (!project) return;
    res.json(await governance.listChanges(project.companyId, project.id, req.params.profileId as string));
  });
  router.post("/projects/:id/workspace-profiles/:profileId/changes", validate(workspaceChangeRequestSchema), async (req, res) => {
    const project = await guards.read(req, res); if (!project || !await guards.write(req, res, project)) return;
    res.status(201).json(await governance.request(project.companyId, project.id, req.params.profileId as string, req.actor, req.body));
  });
  router.post("/projects/:id/workspace-changes/:changeId/review", validate(workspaceReviewSchema), async (req, res) => {
    const project = await guards.read(req, res); if (!project || !await guards.manage(req, res, project)) return;
    res.json(await governance.review(project.companyId, project.id, req.params.changeId as string, req.actor, req.body));
  });
  router.post("/projects/:id/workspace-profiles/:profileId/rollback", validate(workspaceRollbackSchema), async (req, res) => {
    const project = await guards.read(req, res); if (!project || !await guards.manage(req, res, project)) return;
    res.status(201).json(await governance.rollbackDraft(project.companyId, project.id, req.params.profileId as string, req.actor, req.body));
  });
  router.post("/projects/:id/workspace-revocations", validate(workspaceRevocationSchema), async (req, res) => {
    const project = await guards.read(req, res); if (!project || !await guards.manage(req, res, project)) return;
    res.json(await governance.revoke(project.companyId, project.id, req.actor, req.body));
  });
}
