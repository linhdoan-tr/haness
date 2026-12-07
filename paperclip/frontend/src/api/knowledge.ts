import {api} from "./client";

export interface KnowledgeIngest {
    status: string;
    chunkCount: number;
    lastIndexedAt: string | null;
    stale: boolean;
    error: string | null;
}

export interface KnowledgeSummary {
    id: string;
    title: string | null;
    source: string;
    folderId: string | null;
    tags: string[];
    updatedAt: string;
    createdAt: string;
    ingest: KnowledgeIngest;
}

export interface KnowledgeDocument extends KnowledgeSummary {
    body: string;
    format: string;
}

export interface KnowledgeSearchHit {
    documentId: string;
    revisionId: string;
    chunkIndex: number;
    heading?: string;
    title?: string;
    source?: string;
    score: number;
    snippet: string;
    text: string;
}

export interface KnowledgeInput {
    title?: string | null;
    body: string;
    source?: string;
    folderId?: string | null;
    tags?: string[];
}

const base = (companyId: string) => `/companies/${encodeURIComponent(companyId)}/knowledge`;

export const knowledgeApi = {
    list: (companyId: string) => api.get<{ documents: KnowledgeSummary[] }>(base(companyId)),

    get: (companyId: string, id: string) =>
        api.get<{ document: KnowledgeDocument }>(`${base(companyId)}/${encodeURIComponent(id)}`),

    create: (companyId: string, input: KnowledgeInput) =>
        api.post<{ document: KnowledgeSummary }>(base(companyId), input),

    update: (companyId: string, id: string, input: KnowledgeInput) =>
        api.put<{ document: KnowledgeSummary }>(`${base(companyId)}/${encodeURIComponent(id)}`, input),

    remove: (companyId: string, id: string) =>
        api.delete<{ deleted: boolean }>(`${base(companyId)}/${encodeURIComponent(id)}`),

    reindex: (companyId: string, id: string) =>
        api.post<{ reindexing: boolean }>(`${base(companyId)}/${encodeURIComponent(id)}/reindex`, {}),

    search: (companyId: string, query: string, topK?: number) =>
        api.post<{ query: string; count: number; results: KnowledgeSearchHit[] }>(`${base(companyId)}/search`, {
            query,
            topK,
        }),

    addSpace: (companyId: string, name: string, documentIds: string[]) =>
        api.post<{ updated: number }>(`${base(companyId)}/spaces/add`, {name, documentIds}),

    renameSpace: (companyId: string, from: string, to: string) =>
        api.post<{ updated: number }>(`${base(companyId)}/spaces/rename`, {from, to}),

    deleteSpace: (companyId: string, name: string) =>
        api.post<{ updated: number }>(`${base(companyId)}/spaces/delete`, {name}),
};
