import type { AgentTaskRun, AgentTaskRunWithSteps, StartAgentTaskRunInput } from "@paperclipai/shared";
import { api } from "./client";

export const agentTaskRunsApi = {
  list: (taskId: string) => api.get<AgentTaskRun[]>(`/agent-tasks/${taskId}/runs`),
  start: (taskId: string, data: StartAgentTaskRunInput = {}) =>
    api.post<AgentTaskRun>(`/agent-tasks/${taskId}/runs`, data),
  get: (runId: string) => api.get<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}`),
  approve: (runId: string) => api.post<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}/approve`, {}),
  reject: (runId: string) => api.post<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}/reject`, {}),
};
