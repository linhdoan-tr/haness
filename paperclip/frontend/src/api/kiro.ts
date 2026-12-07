import {api} from "./client";

export interface KiroConnectionView {
    hasAuthToken: boolean;
    hasSsoToken: boolean;
    profileArn: string | null;
    region: string | null;
    accountLabel: string | null;
    status: string;
    lastError: string | null;
    lastVerifiedAt: string | null;
    updatedAt: string;
}

export const kiroApi = {
    getConnection: () =>
        api.get<{ connected: boolean; connection: KiroConnectionView | null }>(`/me/kiro/connection`),

    saveConnection: (input: { authToken: string; ssoToken?: string | null }) =>
        api.put<{ connected: boolean; connection: KiroConnectionView }>(`/me/kiro/connection`, input),

    deleteConnection: () => api.delete<{ connected: boolean }>(`/me/kiro/connection`),

    test: () => api.post<{ ok: boolean; region: string; accountLabel: string | null }>(`/me/kiro/test`, {}),
};
