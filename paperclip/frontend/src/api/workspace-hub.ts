import type { WorkspaceCapability, WorkspaceChangeRequest, WorkspaceContextPreview, WorkspaceContextRole } from "@paperclipai/shared";
import { api } from "./client";

const path = (projectId: string, companyId: string, suffix: string) => `/projects/${encodeURIComponent(projectId)}${suffix}?companyId=${encodeURIComponent(companyId)}`;
export interface WorkspaceHubSummary {
  projectId: string; capabilities: WorkspaceCapability[]; authEpoch: number; revokedVersionIds: string[]; observedAt: string;
  profiles: Array<{id: string; currentPublishedVersion: number | null; draftRevision: number; isPrimary: boolean; publishedVersionId?: string | null}>;
  tasks: Array<{id: string; title: string; status: string; priority: string; updatedAt: string}>;
  runs: Array<{id: string; taskId: string; title: string; status: string; error: string | null; startedAt: string | null; finishedAt: string | null; createdAt: string}>;
  activity: Array<{id: string; action: string; actorId: string; actorType: string; createdAt: string}>;
  limits: {tasks: number; runs: number; activity: number};
}
export const workspaceHubApi = {
  acceptExecution:(projectId:string,companyId:string,runId:string,evidenceHash:string,reason:string)=>api.post(path(projectId,companyId,`/executions/${encodeURIComponent(runId)}/review`),{evidenceHash,reason}),
  summary: (projectId: string, companyId: string) => api.get<WorkspaceHubSummary>(path(projectId, companyId, "/workspace-hub")),
  preview: (projectId: string, companyId: string, input: {versionId: string; repositoryWorkspaceId?: string; taskId?: string; role: WorkspaceContextRole}) => api.post<WorkspaceContextPreview>(path(projectId, companyId, "/context-previews"), input),
  changes: (projectId: string, companyId: string, profileId: string) => api.get<WorkspaceChangeRequest[]>(path(projectId, companyId, `/workspace-profiles/${encodeURIComponent(profileId)}/changes`)),
  request: (projectId: string, companyId: string, profileId: string, expectedDraftRevision: number, reason: string) => api.post<WorkspaceChangeRequest>(path(projectId, companyId, `/workspace-profiles/${encodeURIComponent(profileId)}/changes`), {expectedDraftRevision, reason}),
  review: (projectId: string, companyId: string, changeId: string, decision: "approved" | "rejected", configHash: string, reason: string) => api.post<WorkspaceChangeRequest>(path(projectId, companyId, `/workspace-changes/${encodeURIComponent(changeId)}/review`), {decision, configHash, reason}),
  rollback: (projectId: string, companyId: string, profileId: string, versionId: string, expectedDraftRevision: number, reason: string) => api.post(path(projectId, companyId, `/workspace-profiles/${encodeURIComponent(profileId)}/rollback`), {versionId, expectedDraftRevision, reason}),
  revoke: (projectId: string, companyId: string, versionId: string, reason: string) => api.post<{authEpoch: number}>(path(projectId, companyId, "/workspace-revocations"), {versionId, reason}),
};
