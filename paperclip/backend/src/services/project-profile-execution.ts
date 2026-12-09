import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { projectWorkspaceProfileVersions, projectWorkspaces, type Db } from "@paperclipai/db";
import type { AgentTaskExecution, ProjectWorkspaceProfileConfig, StartAgentTaskRunInput } from "@paperclipai/shared";
import { badRequest, notFound } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";

type PublishedVersion = { id: string; profileId: string; version: number; config: ProjectWorkspaceProfileConfig };
type Repository = { id: string; name: string; cwd: string | null; repoUrl: string | null };

/** The execution engine copies one directory per run. Multiple scoped sources require an explicit choice. */
export function freezeProfileExecution(version: PublishedVersion, repositories: Repository[], repositoryId?: string) {
  const config = structuredClone(version.config);
  const scope = config.repositoryWorkspaceIds;
  if (!scope.length) throw badRequest("The published profile needs a repository before it can run");
  if (scope.some(id => !repositories.some(repository => repository.id === id))) {
    throw badRequest("A published profile repository is unavailable in this project");
  }
  if (repositoryId && !scope.includes(repositoryId)) throw badRequest("Repository is outside the published profile scope");
  if (!repositoryId && scope.length > 1) throw badRequest("Select a repository from the published profile scope");
  const repository = repositories.find(candidate => candidate.id === (repositoryId ?? scope[0]));
  if (!repository?.cwd) throw badRequest("Configure a local directory for the selected profile repository");
  const source = { id: repository.id, name: repository.name, cwd: repository.cwd, repoUrl: repository.repoUrl };
  const baseline = { versionId: version.id, profileId: version.profileId, version: version.version, config };
  return {
    profile: { ...baseline, sha256: createHash("sha256").update(JSON.stringify({ ...baseline, source })).digest("hex") },
    source,
  };
}

export async function resolveProfileExecution(db: Db, companyId: string, actor: AuthorizationActor, projectId: string | null, input: StartAgentTaskRunInput) {
  if (!input.workspaceProfileVersionId) {
    if (input.repositoryWorkspaceId) throw badRequest("Select a published workspace profile first");
    return null;
  }
  if (!projectId) throw badRequest("Link a project before selecting a workspace profile");
  const { accessService } = await import("./access.js");
  const decision = await accessService(db).decide({ actor, action: "project:read", resource: { type: "project", companyId, projectId } });
  if (!decision.allowed) throw notFound("Project not found");
  const [version] = await db.select().from(projectWorkspaceProfileVersions).where(and(
    eq(projectWorkspaceProfileVersions.id, input.workspaceProfileVersionId),
    eq(projectWorkspaceProfileVersions.companyId, companyId),
    eq(projectWorkspaceProfileVersions.projectId, projectId),
  ));
  if (!version) throw notFound("Published workspace profile version not found");
  const repositories = version.config.repositoryWorkspaceIds.length ? await db.select().from(projectWorkspaces).where(and(
    eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId),
    inArray(projectWorkspaces.id, version.config.repositoryWorkspaceIds),
  )) : [];
  return freezeProfileExecution(version, repositories, input.repositoryWorkspaceId);
}

export function profileExecutionBrief(profile: AgentTaskExecution["workspaceProfile"]) {
  if (!profile) return "";
  return [`Workspace profile: ${profile.config.name} (v${profile.version})`, `Baseline SHA-256: ${profile.sha256}`, profile.config.contextInstructions].filter(Boolean).join("\n");
}
