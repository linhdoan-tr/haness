import {api} from "./client";

export interface JiraConnectionView {
    baseUrl: string;
    email: string;
    defaultJql: string | null;
    updatedAt: string;
}

export interface JiraIssueSummary {
    key: string;
    id: string;
    summary: string;
    status: string;
    statusCategory: string;
    issueType: string | null;
    priority: string | null;
    assignee: string | null;
    url: string;
}

export interface JiraTrackedIssue {
    jiraKey: string;
    jiraStatus: string | null;
    issueId: string;
    identifier: string | null;
    title: string;
    status: string;
    projectId: string | null;
    lastSyncedAt: string;
}

const base = (companyId: string) => `/companies/${encodeURIComponent(companyId)}/jira`;

export const jiraApi = {
    getConnection: (companyId: string) =>
        api.get<{ connected: boolean; connection: JiraConnectionView | null }>(`${base(companyId)}/connection`),

    saveConnection: (
        companyId: string,
        input: { baseUrl: string; email: string; token: string; defaultJql?: string | null },
    ) => api.put<{ connected: boolean; connection: JiraConnectionView }>(`${base(companyId)}/connection`, input),

    deleteConnection: (companyId: string) =>
        api.delete<{ connected: boolean }>(`${base(companyId)}/connection`),

    test: (companyId: string) => api.post<{ ok: boolean; account: string }>(`${base(companyId)}/test`, {}),

    search: (companyId: string, jql: string) =>
        api.get<{ issues: JiraIssueSummary[] }>(`${base(companyId)}/search?jql=${encodeURIComponent(jql)}`),

    import: (companyId: string, input: { jiraKey: string; projectId?: string | null }) =>
        api.post<{ tracked: JiraTrackedIssue }>(`${base(companyId)}/import`, input),

    tracked: (companyId: string) =>
        api.get<{ tracked: JiraTrackedIssue[] }>(`${base(companyId)}/tracked`),

    resync: (companyId: string) => api.post<{ updated: number }>(`${base(companyId)}/resync`, {}),

    push: (companyId: string) => api.post<{ pushed: number }>(`${base(companyId)}/push`, {}),

    sync: (companyId: string) => api.post<{ pushed: number; pulled: number }>(`${base(companyId)}/sync`, {}),
};
