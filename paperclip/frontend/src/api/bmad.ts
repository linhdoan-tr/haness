import type { AgentBmadInfo } from "@paperclipai/shared";
import { api } from "./client";

export const bmadApi = {
    get: (agentId: string, companyId?: string) => api.get<AgentBmadInfo>(
        `/agents/${encodeURIComponent(agentId)}/bmad${companyId ? `?companyId=${encodeURIComponent(companyId)}` : ""}`,
    ),
};
