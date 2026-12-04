/**
 * Luồng search: query → embed → retrieve dense (Qdrant, lọc company) → rerank
 * (bge-reranker-v2-m3) → top-K.
 *
 * Pha 4: dense + rerank. Hybrid sparse (bge-m3) là Pha 4.1 khi xác nhận Infinity
 * xuất được sparse vector. Company-scoped: companyId từ token, filter fail-closed.
 */
import { embed, rerank } from "./infinity.js";
import { searchDense, type SearchFilterOpts, type DenseHit } from "./qdrant.js";

export interface SearchInput {
  query: string;
  topK?: number;
  /** Số ứng viên lấy từ Qdrant trước khi rerank. */
  candidateK?: number;
  filter?: SearchFilterOpts;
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

const SNIPPET_CHARS = 300;

function snippetOf(text: string): string {
  const t = text.trim();
  return t.length <= SNIPPET_CHARS ? t : t.slice(0, SNIPPET_CHARS).trimEnd() + "…";
}

export async function searchKnowledge(companyId: string, input: SearchInput): Promise<SearchHit[]> {
  const query = input.query.trim();
  if (!query) return [];

  const topK = Math.min(Math.max(input.topK ?? 5, 1), 50);
  const candidateK = Math.min(Math.max(input.candidateK ?? topK * 6, topK), 100);

  const [queryVec] = await embed([query]);
  if (!queryVec) return [];

  const hits: DenseHit[] = await searchDense(companyId, queryVec, candidateK, input.filter ?? {});
  if (hits.length === 0) return [];

  // Rerank theo chunkText gốc.
  const docs = hits.map((h) => h.payload.chunkText);
  const ranked = await rerank(query, docs);

  return ranked.slice(0, topK).map((r) => {
    const p = hits[r.index]!.payload;
    return {
      documentId: p.documentId,
      revisionId: p.revisionId,
      chunkIndex: p.chunkIndex,
      heading: p.heading,
      title: p.title,
      source: p.source,
      score: r.score,
      snippet: snippetOf(p.chunkText),
      text: p.chunkText,
    };
  });
}
