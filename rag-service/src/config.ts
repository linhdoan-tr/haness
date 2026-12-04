/**
 * Cấu hình rag-service, đọc từ biến môi trường (xem .env.example).
 * Không có framework config nặng — chỉ gom env + mặc định hợp lý tại một chỗ.
 */

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required env var ${name}`);
  }
  return v;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${v}"`);
  return n;
}

export const config = {
  port: num("RAG_SERVICE_PORT", 8900),

  // Secret HMAC để xác thực token per-company do paperclip mint.
  // Bắt buộc có thật khi chạy; mặc định "change-me" chỉ để dev cục bộ.
  secret: env("RAG_SERVICE_SECRET", "change-me"),

  qdrant: {
    url: env("QDRANT_URL", "http://127.0.0.1:6333"),
    apiKey: process.env.QDRANT_API_KEY || undefined,
    // Một collection dùng chung, phân tách công ty bằng payload companyId.
    collection: env("RAG_COLLECTION", "knowledge"),
    // Số chiều vector dense của bge-m3.
    dim: num("RAG_EMBED_DIM", 1024),
  },

  infinity: {
    url: env("INFINITY_URL", "http://127.0.0.1:7997"),
    embedModel: env("RAG_EMBED_MODEL", "BAAI/bge-m3"),
    rerankModel: env("RAG_RERANK_MODEL", "BAAI/bge-reranker-v2-m3"),
  },
} as const;

export type Config = typeof config;
