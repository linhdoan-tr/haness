import {api} from "./client";

export interface GitlabConnectionView {
    baseUrl: string;
    accountName: string | null;
    updatedAt: string;
}

export interface GitlabRepoSummary {
    id: string;
    name: string;
    pathWithNamespace: string;
    description: string | null;
    webUrl: string;
    defaultBranch: string | null;
    lastActivityAt: string | null;
}

export interface GitlabLinkedRepo {
    gitlabProjectId: string;
    name: string;
    pathWithNamespace: string;
    webUrl: string | null;
}

const base = (companyId: string) => `/companies/${encodeURIComponent(companyId)}/gitlab`;

export const gitlabApi = {
    getConnection: (companyId: string) =>
        api.get<{ connected: boolean; connection: GitlabConnectionView | null }>(`${base(companyId)}/connection`),

    saveConnection: (companyId: string, input: { baseUrl: string; token: string }) =>
        api.put<{ connected: boolean; connection: GitlabConnectionView }>(`${base(companyId)}/connection`, input),

    deleteConnection: (companyId: string) =>
        api.delete<{ connected: boolean }>(`${base(companyId)}/connection`),

    test: (companyId: string) => api.post<{ ok: boolean; account: string }>(`${base(companyId)}/test`, {}),

    repositories: (companyId: string, search?: string) =>
        api.get<{ repositories: GitlabRepoSummary[] }>(
            `${base(companyId)}/repositories${search ? `?search=${encodeURIComponent(search)}` : ""}`,
        ),

    projectRepos: (companyId: string, projectId: string) =>
        api.get<{
            repos: GitlabLinkedRepo[]
        }>(`${base(companyId)}/projects/${encodeURIComponent(projectId)}/repositories`),

    setProjectRepos: (companyId: string, projectId: string, repos: GitlabLinkedRepo[]) =>
        api.put<{ repos: GitlabLinkedRepo[] }>(
            `${base(companyId)}/projects/${encodeURIComponent(projectId)}/repositories`,
            {repos},
        ),
};
