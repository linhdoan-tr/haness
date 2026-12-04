/**
 * Bọc Qdrant client: đảm bảo collection tồn tại + các thao tác theo company.
 *
 * Một collection dùng chung (config.qdrant.collection), phân tách công ty bằng
 * payload `companyId` (có payload index để filter nhanh). Mọi thao tác đọc/ghi
 * bắt buộc đi kèm filter companyId ở tầng trên (service), fail-closed.
 */
import { QdrantClient } from "@qdrant/js-client-rest";
import { config } from "./config.js";

export const qdrant = new QdrantClient({ url: config.qdrant.url, apiKey: config.qdrant.apiKey });

const DENSE_VECTOR = "dense";

export function companyFilter(companyId: string) {
  return { must: [{ key: "companyId", match: { value: companyId } }] };
}

/**
 * Tạo collection nếu chưa có. Dense vector (bge-m3) bật trước; sparse (hybrid)
 * sẽ bổ sung ở Pha 3. Idempotent — gọi lại không tạo trùng.
 */
export async function ensureCollection(): Promise<void> {
  const name = config.qdrant.collection;
  const existing = await qdrant.getCollections();
  const found = existing.collections.some((c) => c.name === name);
  if (!found) {
    await qdrant.createCollection(name, {
      vectors: {
        [DENSE_VECTOR]: { size: config.qdrant.dim, distance: "Cosine" },
      },
    });
  }
  // Payload index cho companyId (an toàn khi gọi lại — Qdrant bỏ qua nếu đã có).
  try {
    await qdrant.createPayloadIndex(name, { field_name: "companyId", field_schema: "keyword" });
  } catch {
    // Đã tồn tại index — bỏ qua.
  }
}

export async function countForCompany(companyId: string): Promise<number> {
  const res = await qdrant.count(config.qdrant.collection, {
    filter: companyFilter(companyId),
    exact: true,
  });
  return res.count;
}

export async function collectionStatus(): Promise<{ name: string; dim: number; pointsTotal: number }> {
  const name = config.qdrant.collection;
  const info = await qdrant.getCollection(name);
  return { name, dim: config.qdrant.dim, pointsTotal: info.points_count ?? 0 };
}

export interface ChunkPayload {
  companyId: string;
  documentId: string;
  revisionId: string;
  folderId?: string;
  source?: string;
  title?: string;
  chunkIndex: number;
  chunkText: string;
  heading?: string;
  tags?: string[];
  createdAt: string;
  [key: string]: unknown;
}

export interface UpsertChunk {
  id: string;
  dense: number[];
  payload: ChunkPayload;
}

function documentFilter(companyId: string, documentId: string) {
  return {
    must: [
      { key: "companyId", match: { value: companyId } },
      { key: "documentId", match: { value: documentId } },
    ],
  };
}

/** Đếm điểm của một (company, document, revision) — để bỏ qua ingest trùng revision. */
export async function countDocumentRevision(
  companyId: string,
  documentId: string,
  revisionId: string,
): Promise<number> {
  const res = await qdrant.count(config.qdrant.collection, {
    filter: {
      must: [
        { key: "companyId", match: { value: companyId } },
        { key: "documentId", match: { value: documentId } },
        { key: "revisionId", match: { value: revisionId } },
      ],
    },
    exact: true,
  });
  return res.count;
}

/** Xóa mọi điểm của một document (mọi revision) trong phạm vi company. */
export async function deleteDocumentPoints(companyId: string, documentId: string): Promise<void> {
  await qdrant.delete(config.qdrant.collection, {
    filter: documentFilter(companyId, documentId),
    wait: true,
  });
}

export interface SearchFilterOpts {
  folderId?: string;
  source?: string;
  documentIds?: string[];
  tags?: string[];
}

/** Dựng filter Qdrant: luôn gắn companyId (fail-closed), cộng các điều kiện tùy chọn. */
export function buildSearchFilter(companyId: string, opts: SearchFilterOpts = {}) {
  const must: Record<string, unknown>[] = [{ key: "companyId", match: { value: companyId } }];
  if (opts.folderId) must.push({ key: "folderId", match: { value: opts.folderId } });
  if (opts.source) must.push({ key: "source", match: { value: opts.source } });
  if (opts.documentIds && opts.documentIds.length) must.push({ key: "documentId", match: { any: opts.documentIds } });
  if (opts.tags && opts.tags.length) must.push({ key: "tags", match: { any: opts.tags } });
  return { must };
}

export interface DenseHit {
  score: number;
  payload: ChunkPayload;
}

/** Tìm dense theo vector query, lọc company (+tùy chọn). */
export async function searchDense(
  companyId: string,
  queryVector: number[],
  limit: number,
  opts: SearchFilterOpts = {},
): Promise<DenseHit[]> {
  const res = await qdrant.query(config.qdrant.collection, {
    query: queryVector,
    using: DENSE_VECTOR,
    filter: buildSearchFilter(companyId, opts),
    limit,
    with_payload: true,
  });
  return res.points.map((r) => ({ score: r.score, payload: r.payload as unknown as ChunkPayload }));
}

/** Upsert các chunk (named vector "dense"). */
export async function upsertChunks(points: UpsertChunk[]): Promise<void> {
  if (points.length === 0) return;
  await qdrant.upsert(config.qdrant.collection, {
    wait: true,
    points: points.map((p) => ({
      id: p.id,
      vector: { [DENSE_VECTOR]: p.dense },
      payload: p.payload,
    })),
  });
}

export { DENSE_VECTOR };
