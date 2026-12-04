/**
 * Điểm khởi động rag-service.
 * Đảm bảo collection tồn tại (best-effort), rồi lắng nghe HTTP.
 */
import { config } from "./config.js";
import { createServer } from "./server.js";
import { ensureCollection } from "./qdrant.js";

async function main(): Promise<void> {
  try {
    await ensureCollection();
    console.log(`[rag-service] collection "${config.qdrant.collection}" ready (dim=${config.qdrant.dim})`);
  } catch (err) {
    // Không chặn khởi động: /healthz sẽ phản ánh Qdrant chưa sẵn sàng.
    console.warn(`[rag-service] ensureCollection failed (sẽ thử lại khi có request): ${String(err).slice(0, 200)}`);
  }

  if (config.secret === "change-me") {
    console.warn("[rag-service] CẢNH BÁO: RAG_SERVICE_SECRET đang là mặc định 'change-me' — chỉ dùng cho dev.");
  }

  const app = createServer();
  app.listen(config.port, () => {
    console.log(`[rag-service] listening on http://127.0.0.1:${config.port}`);
    console.log(`[rag-service]   qdrant=${config.qdrant.url}  infinity=${config.infinity.url}`);
  });
}

void main();
