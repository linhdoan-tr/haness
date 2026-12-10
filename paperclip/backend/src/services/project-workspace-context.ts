import { expandSubflows } from "./agent-task-graph.js";
import type { WorkflowGraph } from "@paperclipai/shared";
import { fingerprintWorkspaceDirectory } from "./project-workspace-fingerprint.js";
import { and, eq } from "drizzle-orm";
import { agentTasks, projects, projectWorkspaces, projectWorkspaceProfiles, projectWorkspaceProfileVersions, projectWorkspaceSecurity, projectWorkspaceContextSnapshots, workflowDefinitions, type Db } from "@paperclipai/db";
import type { ProjectWorkspaceHubConfig, WorkspaceContextManifest, WorkspaceContextPreview, WorkspaceContextRole, WorkspaceCapability } from "@paperclipai/shared";
import { conflict, forbidden, notFound, unprocessable } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { accessService } from "./access.js";
import { canonicalWorkspaceHash, workspaceActorKey } from "./project-workspace-governance.js";
import { git } from "./agent-task-workspace.js";

export const workspaceHubCapabilities: WorkspaceCapability[] = [
  {id: "profile_versions", status: "supported", evidence: "Native project profiles: immutable versions and row-locked publication."},
  {id: "configuration_approval", status: "supported", evidence: "Approval binds configuration hash, draft revision and base version; separate reviewer enforced by policy."},
  {id: "context_snapshot", status: "supported", evidence: "Canonical context digest, task/workflow fingerprints, PostgreSQL auth epoch and immutable run snapshot."},
  {id: "isolated_directory", status: "supported", evidence: "Agent Task runner creates a separate directory/worktree for each run and executable step."},
  {id: "scoped_filesystem_sandbox", status: "unsupported", evidence: "Local worktrees/copies do not enforce per-path permissions, process isolation or network egress."},
  {id: "external_credential_revocation", status: "unverified", evidence: "No verified credential broker/tool gateway for Git, CI or knowledge providers in this checkout."},
  {id: "external_source_materialization", status: "unsupported", evidence: "The Hub registry records references; it does not fetch or certify external source revisions."},
  {id: "delegated_agent_admission", status: "unverified", evidence: "Hub context admission currently requires a human requester. Legacy agent task admission remains unchanged."},
  {id: "story_compiler", status: "unsupported", evidence: "Approved-revision compilation and Jira ownership synchronization are not implemented."},
];

/** Selection does not confer authorization. Unsupported security requirements are blockers. */
export function resolveWorkspaceResources(config: ProjectWorkspaceHubConfig, role: WorkspaceContextRole, baseInstructions: string, now: Date) {
  const resources: WorkspaceContextManifest["resources"] = [];
  const blockers: WorkspaceContextManifest["blockers"] = [];
  const warnings: string[] = [];
  const instructions = [baseInstructions];
  if (config.risk === "high") blockers.push({code: "ISOLATION_UNVERIFIED", message: "High-risk execution requires a verified sandbox and credential gateway. Local pilot execution is unavailable for this profile."});
  for (const resource of config.resources) {
    let selection: "included" | "on_demand" | "excluded" = resource.selection === "default" ? "included" : resource.selection;
    let reason = selection === "included" ? "Selected by the published profile; does not grant tool permissions" : "Profile selection";
    const restricted = resource.classification === "restricted";
    if (restricted) { selection = "excluded"; reason = "Resource authorization is unavailable"; }
    else if (resource.status === "disabled") { selection = "excluded"; reason = "Resource is disabled"; }
    else if (resource.roles.length && !resource.roles.includes(role)) { selection = "excluded"; reason = "Not selected for this role"; }
    else if (resource.expiresAt && new Date(resource.expiresAt) <= now) { selection = "excluded"; reason = "Resource verification has expired"; }
    if (resource.mandatory && selection !== "included") blockers.push({code: "MANDATORY_CONTEXT_DENIED", message: restricted ? "A required resource cannot be authorized" : `${resource.name}: ${reason}`});
    if (selection === "included") {
      if (resource.status !== "verified") {
        selection = "excluded"; reason = "Resource has not been verified";
        if (resource.mandatory) blockers.push({code: "MANDATORY_CONTEXT_UNVERIFIED", message: `${resource.name} needs verification`});
      } else if (["source", "environment", "skill", "quality", "policy"].includes(resource.kind)) {
        selection = "on_demand"; reason = "Reference only; no verified execution/materialization adapter";
        if (resource.mandatory) blockers.push({code: "EXTERNAL_CONTEXT_UNAVAILABLE", message: `${resource.name} requires a verified adapter before execution`});
      } else if (["instruction", "specification"].includes(resource.kind)) {
        if (!resource.content.trim() || !resource.revision) {
          selection = "excluded"; reason = "A versioned inline document is required";
          if (resource.mandatory) blockers.push({code: "MANDATORY_DOCUMENT_MISSING", message: `${resource.name} has no versioned document content`});
        } else instructions.push(`## ${resource.name} (${resource.revision})\n${resource.content}`);
      }
    }
    if (resource.kind === "repository" && resource.selection !== "excluded" && resource.access !== "excluded" && (resource.paths.length > 0 || resource.access !== "editable")) blockers.push({code: "SCOPED_EXECUTION_UNSUPPORTED", message: `${restricted ? "A repository" : resource.name}: the local runner cannot enforce subpath, read-only or conditional access`});
    if (resource.kind === "skill" && resource.selection !== "excluded" && (!resource.digest || !resource.revision || /^(latest|main|master)$/i.test(resource.revision))) {
      if (resource.mandatory) blockers.push({code: "SKILL_NOT_PINNED", message: "Required skills need an immutable revision and SHA-256 digest"});
      else warnings.push("An optional skill is not pinned and will not be loaded into execution.");
    }
    resources.push(restricted ? {id: resource.id, kind: resource.kind, name: "Restricted resource", reference: "", revision: "", selection, reason} : {
      id: resource.id, kind: resource.kind, name: resource.name, reference: resource.reference, revision: resource.revision,
      ...(resource.digest ? {digest: resource.digest} : {}), selection, reason,
      ...(selection === "included" && ["instruction", "specification"].includes(resource.kind) ? {content: resource.content, digest: canonicalWorkspaceHash({revision: resource.revision, content: resource.content})} : {}),
    });
  }
  const combined = instructions.filter(Boolean).join("\n\n");
  // Conservative UTF-8 estimate; never an assertion about a provider's tokenizer.
  const estimatedTokens = Math.ceil(Buffer.byteLength(combined, "utf8") / 3);
  if (estimatedTokens > config.tokenBudget) blockers.push({code: "CONTEXT_BUDGET_EXCEEDED", message: "Mandatory context exceeds the configured token budget; shorten or revise the baseline before running"});
  for (const resource of config.resources.filter(item => item.mandatory)) {
    if (resource.dependencies.some(id => resources.find(item => item.id === id)?.selection !== "included")) blockers.push({code: "CONTEXT_DEPENDENCY_MISSING", message: "A mandatory resource has an unavailable dependency"});
  }
  return {resources, blockers, warnings, instructions: combined, estimatedTokens};
}

export async function workspaceSecurityState(db: Db, companyId: string, projectId: string) {
  await db.insert(projectWorkspaceSecurity).values({companyId, projectId}).onConflictDoNothing();
  const [state] = await db.select().from(projectWorkspaceSecurity).where(and(eq(projectWorkspaceSecurity.companyId, companyId), eq(projectWorkspaceSecurity.projectId, projectId)));
  if (!state) throw notFound("Project security state not found");
  return state;
}
export async function assertWorkspaceLiveAccess(db: Db, companyId: string, projectId: string, actor: AuthorizationActor, versionId: string, epoch: number, operation: "read" | "execute" = "execute") {
  const [state] = await db.select().from(projectWorkspaceSecurity).where(and(eq(projectWorkspaceSecurity.companyId, companyId), eq(projectWorkspaceSecurity.projectId, projectId)));
  const [project] = await db.select({archivedAt: projects.archivedAt}).from(projects).where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
  if (!state || !project || project.archivedAt || state.authEpoch !== epoch || state.revokedVersionIds.includes(versionId)) throw forbidden("WORKSPACE_AUTHORIZATION_REVOKED: context is stale or its published version is revoked");
  const allowed = await accessService(db).decide({actor, action: operation === "read" ? "project:read" : "project:write_workspace", resource: operation === "read" ? {type:"project",companyId,projectId} : {type: "issue", companyId, projectId, assigneeAgentId: actor.type === "agent" ? actor.agentId ?? null : null}, scope: {projectId}});
  if (!allowed.allowed) throw forbidden("WORKSPACE_AUTHORIZATION_REVOKED: execution permission is no longer available");
}

export async function createWorkspaceContextPreview(db: Db, companyId: string, projectId: string, actor: AuthorizationActor, input: {versionId: string; repositoryWorkspaceId?: string; taskId?: string; role: WorkspaceContextRole}): Promise<WorkspaceContextPreview> {
  const access = await accessService(db).decide({actor, action: "project:read", resource: {type: "project", companyId, projectId}});
  if (!access.allowed) throw notFound("Project not found");
  const [project] = await db.select().from(projects).where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
  const [version] = await db.select().from(projectWorkspaceProfileVersions).where(and(eq(projectWorkspaceProfileVersions.companyId, companyId), eq(projectWorkspaceProfileVersions.projectId, projectId), eq(projectWorkspaceProfileVersions.id, input.versionId)));
  if (!project || !version) throw notFound("Published workspace version not found");
  if (!version.config.hub) throw unprocessable("This legacy profile has no Hub context configuration");
  const state = await workspaceSecurityState(db, companyId, projectId);
  const config = version.config;
  const resolved = resolveWorkspaceResources(config.hub!, input.role, config.contextInstructions, new Date());
  const blockers = resolved.blockers;
  if (project.archivedAt) blockers.push({code: "PROJECT_ARCHIVED", message: "Archived projects cannot admit new execution"});
  if (state.revokedVersionIds.includes(version.id)) blockers.push({code: "VERSION_REVOKED", message: "This published workspace version has been revoked"});
  const repositoryIds = config.repositoryWorkspaceIds;
  const repositoryId = input.repositoryWorkspaceId ?? (repositoryIds.length === 1 ? repositoryIds[0] : undefined);
  if (repositoryIds.length && !repositoryId) blockers.push({code: "REPOSITORY_SELECTION_REQUIRED", message: "Choose one repository for this execution"});
  if (repositoryId && !repositoryIds.includes(repositoryId)) throw unprocessable("Repository is outside this profile's scope");
  const repositories: WorkspaceContextManifest["repositories"] = [];
  if (repositoryId) {
    const [repository] = await db.select().from(projectWorkspaces).where(and(eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId), eq(projectWorkspaces.id, repositoryId)));
    if (!repository?.cwd) blockers.push({code: "REPOSITORY_UNAVAILABLE", message: "The selected repository has no available local workspace"});
    else {
      const excluded = config.hub!.resources.some(resource => resource.repositoryWorkspaceId === repositoryId && (resource.access === "excluded" || resource.selection === "excluded"));
      if (excluded) blockers.push({code: "REPOSITORY_EXCLUDED", message: "The selected repository is excluded by this profile"});
      let commit: string | null = null;
      try { commit = await git(repository.cwd, ["rev-parse", "--verify", "--end-of-options", `${repository.defaultRef || repository.repoRef || "HEAD"}^{commit}`]); } catch { /* A plain directory remains usable in the explicitly limited pilot. */ }
      let directoryHash: string | null = null;
      try { directoryHash = await fingerprintWorkspaceDirectory(repository.cwd); }
      catch (error) { blockers.push({code: "SOURCE_FINGERPRINT_UNAVAILABLE", message: error instanceof Error ? error.message : "The source directory could not be fingerprinted"}); }
      repositories.push({id: repository.id, name: repository.name, commit, directoryHash, reproducible: !!directoryHash});
      if (!commit) resolved.warnings.push("The selected directory has no Git commit. Source identity uses its content fingerprint; Git history is not available.");
    }
  } else if (config.taskType !== "analysis") blockers.push({code: "REPOSITORY_REQUIRED", message: "Select a repository workspace for execution"});
  let taskHash: string | null = null;
  let workflowHash: string | null = null;
  if (input.taskId) {
    const [task] = await db.select().from(agentTasks).where(and(eq(agentTasks.companyId, companyId), eq(agentTasks.projectId, projectId), eq(agentTasks.id, input.taskId)));
    if (!task) throw notFound("Task not found in this project");
    const [workflow] = task.workflowDefinitionId ? await db.select({graph: workflowDefinitions.graph}).from(workflowDefinitions).where(and(eq(workflowDefinitions.id, task.workflowDefinitionId), eq(workflowDefinitions.companyId, companyId))) : [];
    const expanded = workflow ? await expandSubflows(workflow.graph as WorkflowGraph, async id => {
      const [child] = await db.select({graph:workflowDefinitions.graph}).from(workflowDefinitions).where(and(eq(workflowDefinitions.id,id),eq(workflowDefinitions.companyId,companyId)));
      if(!child)throw notFound("Subflow is unavailable in this company");
      return child.graph as WorkflowGraph;
    }) : null;
    workflowHash = expanded ? canonicalWorkspaceHash(expanded) : null;
    taskHash = canonicalWorkspaceHash({title: task.title,assigneeAgentId:task.assigneeAgentId, type: task.type, spec: task.spec, repo: task.repo, branch: task.branch, workflow: expanded, dependencies: task.dependsOnTaskIds ?? []});
  }
  const manifest: WorkspaceContextManifest = {schemaVersion: "hub.context/v1", companyId, projectId, profileId: version.profileId, versionId: version.id, version: version.version, role: input.role, authEpoch: state.authEpoch, taskId: input.taskId ?? null, taskHash, workflowHash, repositories, ...resolved, tokenBudget: config.hub!.tokenBudget};
  const hash = canonicalWorkspaceHash(manifest);
  const expiresAt = new Date(Date.now() + 5 * 60_000);
  const [snapshot] = await db.insert(projectWorkspaceContextSnapshots).values({companyId, projectId, profileId: version.profileId, version: version.version, requester: workspaceActorKey(actor), hash, authEpoch: state.authEpoch, manifest, expiresAt}).returning();
  return {id: snapshot.id, hash, authEpoch: state.authEpoch, expiresAt: expiresAt.toISOString(), manifest};
}

/** Start resolves again; the preview is evidence, never a credential. */
export async function admitWorkspaceContext(db: Db, companyId: string, projectId: string, actor: AuthorizationActor, input: {previewId: string; hash: string; taskId: string; versionId: string; repositoryWorkspaceId?: string}) {
  if(actor.type!=="board")throw forbidden("HUB_HUMAN_ADMISSION_REQUIRED: delegated execution requires a verified principal/credential gateway");
  const [preview] = await db.select().from(projectWorkspaceContextSnapshots).where(and(eq(projectWorkspaceContextSnapshots.id, input.previewId), eq(projectWorkspaceContextSnapshots.companyId, companyId), eq(projectWorkspaceContextSnapshots.projectId, projectId), eq(projectWorkspaceContextSnapshots.requester, workspaceActorKey(actor))));
  if (!preview || preview.hash !== input.hash || preview.manifest.versionId !== input.versionId || preview.manifest.taskId !== input.taskId || preview.expiresAt.getTime() <= Date.now()) throw conflict("CONTEXT_CHANGED: preview is missing, expired or belongs to different work");
  const fresh = await createWorkspaceContextPreview(db, companyId, projectId, actor, {versionId: input.versionId, taskId: input.taskId, role: preview.manifest.role, repositoryWorkspaceId: input.repositoryWorkspaceId});
  if (fresh.hash !== preview.hash) throw conflict("CONTEXT_CHANGED: refresh the effective context and confirm its changes", {preview: fresh});
  if (fresh.manifest.blockers.length) throw unprocessable("READINESS_BLOCKED: resolve the effective-context blockers before running", {blockers: fresh.manifest.blockers});
  await assertWorkspaceLiveAccess(db, companyId, projectId, actor, input.versionId, fresh.authEpoch);
  return fresh;
}
