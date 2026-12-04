# rag-service

Module RAG độc lập cho paperclip: quản lý tri thức tập trung ("Second Brain"),
tìm kiếm semantic, và cấp tri thức liên quan cho agent (gồm DeepSeek Harness).

Thiết kế đầy đủ: [`paperclip/doc/plans/2026-12-04-rag-knowledge-second-brain.md`](../paperclip/doc/plans/2026-12-04-rag-knowledge-second-brain.md).

## Stack

- **Qdrant** — vector store (payload filter theo company, hybrid dense+sparse).
- **Infinity** — serve model trên **CPU**: `BAAI/bge-m3` (embedding, tiếng Việt tốt)
  + `BAAI/bge-reranker-v2-m3` (reranker). OpenAI-compatible.
- **rag-service** (TypeScript, Pha 2) — điều phối: chunk → embed → upsert → query → rerank.

## Nguồn model & image (link tải)

Infinity tự tải model từ HuggingFace lần đầu chạy (cache ở volume `hf_cache`), không
cần tải tay. Link để tham khảo / tải thủ công / mirror khi cần:

| Thành phần | Link |
| --- | --- |
| Embedding `BAAI/bge-m3` (~2.3 GB) | https://huggingface.co/BAAI/bge-m3 |
| Reranker `BAAI/bge-reranker-v2-m3` (~2.3 GB) | https://huggingface.co/BAAI/bge-reranker-v2-m3 |
| Infinity image (CPU) `michaelf34/infinity:latest-cpu` | https://hub.docker.com/r/michaelf34/infinity |
| Qdrant image `qdrant/qdrant` | https://hub.docker.com/r/qdrant/qdrant |

Tải thủ công vào cache (khi máy serve không ra Internet được) — ví dụ dùng
`huggingface-cli` trên một máy có mạng rồi copy, hoặc đặt biến `HF_HOME` trỏ vào
thư mục đã có model:

```bash
# Cài huggingface_hub ở nơi có Internet, rồi tải về thư mục rồi bê sang volume hf_cache
huggingface-cli download BAAI/bge-m3
huggingface-cli download BAAI/bge-reranker-v2-m3
```

## Pha 1 — hạ tầng (mục này)

Yêu cầu: Docker.

```bash
cp .env.example .env          # chỉnh cổng/model nếu cần

docker compose up -d qdrant   # nhẹ, lên ngay
docker compose up -d infinity # nặng: lần đầu tải model (vài GB), chờ ~5-15'
docker compose logs -f infinity
```

Kiểm tra nhanh:

```bash
# Qdrant sống chưa
curl http://127.0.0.1:6333/healthz

# Infinity: danh sách model đã load
curl http://127.0.0.1:7997/models

# Thử embed (dense)
curl -s http://127.0.0.1:7997/embeddings \
  -H 'content-type: application/json' \
  -d '{"model":"BAAI/bge-m3","input":["xin chào","hello world"]}'

# Thử rerank
curl -s http://127.0.0.1:7997/rerank \
  -H 'content-type: application/json' \
  -d '{"model":"BAAI/bge-reranker-v2-m3","query":"thủ đô Việt Nam","documents":["Hà Nội là thủ đô","Paris ở Pháp"]}'
```

Dừng: `docker compose down` (giữ model/vector trong volume) · xoá sạch: `docker compose down -v`.

## Pha 2 — rag-service (TypeScript)

Service HTTP điều phối, xác thực bằng **token per-company (HMAC)** do paperclip mint.

```bash
cp .env.example .env            # đặt RAG_SERVICE_SECRET thật khi triển khai
pnpm install
pnpm dev                        # tsx watch, http://127.0.0.1:8900
```

Endpoints (Pha 2):

| Route | Auth | Mô tả |
|---|---|---|
| `GET /healthz` | không | Kiểm tra Qdrant + Infinity reachable |
| `GET /v1/collections` | Bearer token | Trạng thái collection + số điểm của company |
| `POST /v1/ingest` | Bearer token | Chunk → embed → upsert. Idempotent theo `revisionId` (trùng → bỏ qua; đổi → thay sạch). Body: `{documentId, revisionId, title?, body, source?, folderId?, tags?, force?}` |
| `POST /v1/ingest/delete` | Bearer token | Xóa mọi chunk của `{documentId}` trong phạm vi company |
| `POST /v1/search` | Bearer token | Semantic search. Body: `{query, topK?, candidateK?, filter?}`. Luồng: embed query → retrieve dense (Qdrant, lọc company) → rerank → top-K `{documentId, revisionId, heading, title, source, score, snippet, text}` |

Hybrid sparse (bge-m3) là **Pha 4.1** — bật khi xác nhận Infinity xuất sparse vector; hiện dùng dense + rerank.

Test nhanh (mint token dev rồi gọi):

```bash
TOKEN=$(pnpm -s mint-token test-co)
curl -s http://127.0.0.1:8900/healthz
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8900/v1/collections
```

## Lưu ý CPU / Windows

- Server không GPU → mọi model chạy CPU; ingest hàng loạt chậm, nên chạy nền.
- Infinity chạy trong Docker để **không phụ thuộc Python của host** (PyTorch thường
  chưa có wheel cho Python 3.14). Không cần Python trên máy cho Pha 1.
- Model cache ở volume `hf_cache`; lần up sau không tải lại.
- Sau khi Docker Desktop restart/crash, container có thể "Up (healthy)" nhưng cổng
  host không phản hồi (port proxy cũ). Khắc phục: `docker restart rag-qdrant`
  (hoặc `docker compose up -d --force-recreate <svc>`) để dựng lại port-forward.
