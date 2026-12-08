import type {
  CreateWorkflowDefinitionInput,
  PublishWorkflowDefinitionInput,
  UpdateWorkflowDefinitionInput,
  WorkflowDefinitionSnapshotV1,
  WorkflowDefinitionStatus,
  WorkflowGraph,
  ImportWorkflowsInput,
} from "@paperclipai/shared";
import { api } from "./client";

export interface WorkflowDefinition {
  id: string;
  companyId: string;
  name: string;
  taskType: string;
  description: string | null;
  status: WorkflowDefinitionStatus;
  version: string;
  graph: WorkflowGraph;
  createdByAgentId: string | null;
  createdByUserId: string | null;
  updatedByAgentId: string | null;
  updatedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowDefinitionVersion {
  id: string;
  companyId: string;
  workflowId: string;
  version: string;
  snapshot: WorkflowDefinitionSnapshotV1;
  releaseNote: string | null;
  createdByAgentId: string | null;
  createdByUserId: string | null;
  createdAt: string;
}

export interface PublishWorkflowResponse {
  workflow: WorkflowDefinition;
  version: WorkflowDefinitionVersion;
}

export const workflowDefinitionsApi = {
  importBundle: (companyId: string, input: ImportWorkflowsInput) => api.post<{ workflows: WorkflowDefinition[]; warnings: string[] }>(`/companies/${companyId}/workflow-definitions/import`, input),
  list: (companyId: string, status?: WorkflowDefinitionStatus) => {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    return api.get<WorkflowDefinition[]>(`/companies/${companyId}/workflow-definitions${query}`);
  },
  create: (companyId: string, data: CreateWorkflowDefinitionInput) =>
    api.post<WorkflowDefinition>(`/companies/${companyId}/workflow-definitions`, data),
  get: (id: string) => api.get<WorkflowDefinition>(`/workflow-definitions/${id}`),
  update: (id: string, data: UpdateWorkflowDefinitionInput) =>
    api.patch<WorkflowDefinition>(`/workflow-definitions/${id}`, data),
  listVersions: (id: string) =>
    api.get<WorkflowDefinitionVersion[]>(`/workflow-definitions/${id}/versions`),
  publish: (id: string, data: PublishWorkflowDefinitionInput) =>
    api.post<PublishWorkflowResponse>(`/workflow-definitions/${id}/publish`, data),
};
