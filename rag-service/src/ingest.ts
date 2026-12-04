/**
 * Luồng ingest: document → chunk → embed → upsert Qdrant.
 *
 * Company-scoped: companyId luôn lấy từ token (tầng route), không từ body.
 * Idempotent: nếu document đã được index đúng revisionId này thì bỏ qua (tiết
 * kiệm embedding trên CPU); ngược lại xóa sạch điểm cũ của document rồi index lại.
 */
import { randomUUID } from "node:crypto";
import { chunkMarkdown } from "./chunk.js";
import { embed } from "./infinity.js";
import {
  countDocumentRevision,
  deleteDocumentPoints,
  upsertChunks,
  type ChunkPayload,
  type UpsertChunk,
} from "./qdrant.js";

export interface IngestInput {
  documentId: string;
  revisionId: string;
  title?: string;
  body: string;
  format?: string;
  folderId?: string;
  source?: string;
  tags?: string[];
  /** Bắt buộc re-index kể cả khi revisionId đã có (mặc định false). */
  force?: boolean;
}

export interface IngestResult {
  documentId: string;
  revisionId: string;
  status: "indexed" | "skipped_already_indexed" | "empty";
  chunkCount: number;
}

export async function ingestDocument(companyId: string, input: IngestInput): Promise<IngestResult> {
  const { documentId, revisionId } = input;

  if (!input.force) {
    const already = await countDocumentRevision(companyId, documentId, revisionId);
    if (already > 0) {
      return { documentId, revisionId, status: "skipped_already_indexed", chunkCount: already };
    }
  }

  const chunks = chunkMarkdown(input.body, input.title);

  // Luôn xóa điểm cũ của document (revision trước) để thay thế sạch.
  await deleteDocumentPoints(companyId, documentId);

  if (chunks.length === 0) {
    return { documentId, revisionId, status: "empty", chunkCount: 0 };
  }

  const vectors = await embed(chunks.map((c) => c.text));
  if (vectors.length !== chunks.length) {
    throw new Error(`embed returned ${vectors.length} vectors for ${chunks.length} chunks`);
  }

  const createdAt = new Date().toISOString();
  const points: UpsertChunk[] = chunks.map((c, i) => {
    const payload: ChunkPayload = {
      companyId,
      documentId,
      revisionId,
      chunkIndex: c.index,
      chunkText: c.text,
      heading: c.heading || undefined,
      title: input.title,
      folderId: input.folderId,
      source: input.source,
      tags: input.tags,
      createdAt,
    };
    return { id: randomUUID(), dense: vectors[i]!, payload };
  });

  await upsertChunks(points);
  return { documentId, revisionId, status: "indexed", chunkCount: points.length };
}

export async function deleteDocument(companyId: string, documentId: string): Promise<void> {
  await deleteDocumentPoints(companyId, documentId);
}
