/**
 * Client gọi Infinity (OpenAI-compatible) để embed + rerank.
 * Dùng global fetch (Node >=18). Không cần SDK.
 */
import { config } from "./config.js";

async function post<T>(path: string, body: unknown, timeoutMs = 120_000): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.infinity.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Infinity ${path} ${res.status}: ${text.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

interface EmbeddingsResponse {
  data: { embedding: number[]; index: number }[];
}

/** Embed danh sách văn bản → mảng vector dense (cùng thứ tự input). */
export async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const res = await post<EmbeddingsResponse>("/embeddings", {
    model: config.infinity.embedModel,
    input: texts,
  });
  return res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

interface RerankResponse {
  results: { index: number; relevance_score: number }[];
}

/** Rerank documents theo query → [{index, score}] giảm dần theo điểm. */
export async function rerank(
  query: string,
  documents: string[],
): Promise<{ index: number; score: number }[]> {
  if (documents.length === 0) return [];
  const res = await post<RerankResponse>("/rerank", {
    model: config.infinity.rerankModel,
    query,
    documents,
  });
  return res.results
    .map((r) => ({ index: r.index, score: r.relevance_score }))
    .sort((a, b) => b.score - a.score);
}

/** Kiểm tra Infinity sống (dùng cho /healthz). */
export async function infinityHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${config.infinity.url}/health`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}
