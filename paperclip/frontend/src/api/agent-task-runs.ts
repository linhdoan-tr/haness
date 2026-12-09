import type { AgentTaskRun, AgentTaskRunWithSteps, StartAgentTaskRunInput } from "@paperclipai/shared";
import { api } from "./client";

export const agentTaskRunsApi = {
  list: (taskId: string) => api.get<AgentTaskRun[]>(`/agent-tasks/${taskId}/runs`),
  start: (taskId: string, data: StartAgentTaskRunInput = {}) =>
    api.post<AgentTaskRun>(`/agent-tasks/${taskId}/runs`, data, {headers:{"Idempotency-Key":data.idempotencyKey??crypto.randomUUID()}}),
  get: (runId: string) => api.get<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}`),
  approve: (runId: string, data: {workflowDefinitionId?:string} = {}) => api.post<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}/approve`, data),
  resume: (runId:string, data:{stepId:string;answers?:string[];confirmRecovery?:boolean}) => api.post<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}/resume`, data),
  reject: (runId: string) => api.post<AgentTaskRunWithSteps>(`/agent-task-runs/${runId}/reject`, {}),
};
