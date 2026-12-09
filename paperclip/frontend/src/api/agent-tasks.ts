import type {
  AgentTaskPriority,
  AgentTaskRunStatus,
  AgentTaskSpecV1,
  AgentTaskStatus,
  CreateAgentTaskInput,
  UpdateAgentTaskInput,
} from "@paperclipai/shared";
import { api } from "./client";

export interface AgentTask {
  id: string;
  companyId: string;
  projectId: string | null;
  workflowDefinitionId: string | null;
  assigneeAgentId: string | null;
  title: string;
  type: string;
  status: AgentTaskStatus;
  priority: AgentTaskPriority;
  jiraKey: string | null;
  repo: string | null;
  branch: string | null;
  ownerUserId: string | null;
  version: number;
  revision: number;
  /** Other agent tasks that must complete before this one can run (dependency ordering). */
  dependsOnTaskIds: string[] | null;
  spec: AgentTaskSpecV1;
  createdByAgentId: string | null;
  createdByUserId: string | null;
  updatedByAgentId: string | null;
  updatedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Latest execution run status, when the list endpoint provides it. */
  lastRunStatus?: AgentTaskRunStatus | null;
  lastRunAt?: string | null;
  lastRunProgress?: { completed: number; total: number } | null;
}

export interface AgentTaskListFilters {
  status?: AgentTaskStatus;
  projectId?: string;
  workflowDefinitionId?: string;
  limit?: number;
  offset?: number;
}

export const agentTasksApi = {
  list: (companyId: string, filters?: AgentTaskListFilters) => {
    const params = new URLSearchParams();
    if (filters?.status) params.set("status", filters.status);
    if (filters?.projectId) params.set("projectId", filters.projectId);
    if (filters?.workflowDefinitionId) params.set("workflowDefinitionId", filters.workflowDefinitionId);
    if (filters?.limit !== undefined) params.set("limit", String(filters.limit));
    if (filters?.offset !== undefined) params.set("offset", String(filters.offset));
    const query = params.toString();
    return api.get<AgentTask[]>(`/companies/${companyId}/agent-tasks${query ? `?${query}` : ""}`);
  },
  listAll: async (companyId: string, filters?: AgentTaskListFilters): Promise<AgentTask[]> => {
    const tasks: AgentTask[] = [];
    const limit = 200;
    for (let offset = 0; ; offset += limit) {
      const page = await agentTasksApi.list(companyId, { ...filters, limit, offset });
      tasks.push(...page);
      if (page.length < limit) return tasks;
    }
  },
  create: (companyId: string, data: CreateAgentTaskInput) => api.post<AgentTask>(`/companies/${companyId}/agent-tasks`, data),
  get: (id: string) => api.get<AgentTask>(`/agent-tasks/${id}`),
  update: (id: string, data: UpdateAgentTaskInput) => api.patch<AgentTask>(`/agent-tasks/${id}`, data),
};
