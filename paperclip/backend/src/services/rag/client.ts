import { mintRagToken } from "./token.js";

/**
 * HTTP client for the standalone rag-service (ingest + search). Each call mints a
 * short-lived per-company token so the rag-service scopes every operation to that
 * company. The service base URL comes from RAG_SERVICE_URL.
 */

export class RagServiceError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "RagServiceError";
  }
}

function baseUrl(): string {
  return process.env.RAG_SERVICE_URL?.replace(/\/+$/, "") ?? "http://127.0.0.1:8900";
}

async function call<T>(companyId: string, path: string, body: unknown, timeoutMs = 120_000): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${mintRagToken(companyId)}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new RagServiceError(`rag-service ${path} ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof RagServiceError) throw err;
    throw new RagServiceError(`rag-service ${path} unreachable: ${String(err).slice(0, 200)}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

export interface IngestPayload {
  documentId: string;
  revisionId: string;
  title?: string;
  body: string;
  source?: string;
  folderId?: string;
  tags?: string[];
  force?: boolean;
}

export interface IngestResult {
  status: "indexed" | "skipped_already_indexed" | "empty";
  chunkCount: number;
}

export interface SearchHit {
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

export const ragClient = {
  ingest: (companyId: string, payload: IngestPayload) =>
    call<IngestResult>(companyId, "/v1/ingest", payload),

  deleteDocument: (companyId: string, documentId: string) =>
    call<{ deleted: boolean }>(companyId, "/v1/ingest/delete", { documentId }),

  search: (
    companyId: string,
    input: { query: string; topK?: number; filter?: Record<string, unknown> },
    timeoutMs?: number,
  ) => call<{ query: string; count: number; results: SearchHit[] }>(companyId, "/v1/search", input, timeoutMs),
};
