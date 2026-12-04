# RAG / Knowledge "Second Brain" — Design

Date: 2026-12-04

Thiết kế hệ thống RAG cho paperclip: quản lý document tập trung ("Second Brain",
tham khảo ý tưởng của Atlas), tìm kiếm semantic, và đưa tri thức liên quan vào
run của agent (bao gồm DeepSeek Harness qua kiro-gateway → Kiro).

> Tài liệu này là bản thiết kế (plan), chưa phải mô tả hành vi đã có. Code và test
> mới là nguồn sự thật khi đã triển khai.

## 1. Mục tiêu & phạm vi

**Mục tiêu v1 (full):**

1. Trang quản lý document tập trung trong paperclip (folders, tag, nguồn, upload,
   trạng thái ingest, semantic search với snippet + nguồn).
2. Ingest tài liệu → chunk → embed → lưu vector; re-ingest khi document đổi.
3. Truy vấn semantic (hybrid dense + sparse) + rerank.
4. Inject tri thức liên quan vào run của agent (dsh/adapter) qua instructions bundle.
5. Company-scoped tuyệt đối; provenance về document/revision; log usage.

**Ngoài phạm vi v1:** knowledge-graph/GraphRAG, trích entity bằng LLM lúc ingest
(đắt), chia sẻ chéo công ty, per-project binding.

## 2. Stack đã chốt

| Mảnh | Chọn | Lý do |
|---|---|---|
| Vector DB | **Qdrant** (Docker) | Payload filter mạnh (company-scope), hybrid dense+sparse native, self-host 1 container |
| Embedding | **bge-m3** | Đa ngữ (tài liệu **tiếng Việt**), CPU-friendly, cho **dense + sparse** trong một model → hybrid không cần model sparse riêng |
| Reranker | **bge-reranker-v2-m3** | Đa ngữ, rerank top-k, CPU chạy được |
| Serve model | **Infinity** (Docker, CPU) | Serve cả embedding + reranker, OpenAI-compat; chạy trong Docker để **không phụ thuộc Python 3.14** của host (PyTorch thường chưa có wheel cho 3.14) |
| rag-service | **TypeScript** | Phần điều phối nhẹ; nằm trong monorepo, tái dùng types + interface connector của paperclip |

Server **không có GPU** → mọi model chạy CPU. bge-m3 + bge-reranker-v2-m3 là lựa
chọn CPU hợp lý; chấp nhận throughput ingest thấp hơn GPU.

## 3. Kiến trúc tổng thể

```
┌─────────────────────────────────────────────────────────────┐
│ paperclip (control plane)                                     │
│  UI  : "Knowledge" (Second Brain) — thư viện doc tập trung    │
│  srv : điều phối ingest + provenance + binding + usage log    │
│        (dựa trên doc/memory-landscape.md: control-plane 2 lớp)│
│  db  : documents/folders (tái dùng) + rag_* (mới)             │
└───────────┬───────────────────────────────────┬──────────────┘
            │ ingest (doc/revision đổi)           │ search (UI)
            ▼                                     ▼
┌─────────────────────────────────────────────────────────────┐
│ rag-service (module mới, TypeScript, HTTP)                    │
│  /ingest  /search  /collections  /healthz                     │
│  + tool face: remember / recall / search  (MCP-compatible)    │
│     ├── embed/rerank ─────────────► Infinity (Docker, CPU)     │
│     │                                 bge-m3 + bge-reranker    │
│     └── upsert/query ─────────────► Qdrant (Docker)           │
└───────────▲───────────────────────────────────────────────── ┘
            │ retrieve (đầu run) → inject vào prompt
┌───────────┴──────────────┐
│ dsh (deepseek_harness)   │
└──────────────────────────┘
```

Hai service phụ trợ (Qdrant, Infinity) chạy Docker giống `paperclip-postgres`.
kiro-gateway giữ nguyên vai trò chat; rag-service lo tri thức. Hai thứ độc lập.

## 4. rag-service (TypeScript)

Service HTTP độc lập, multi-tenant. Xác thực bằng **token per-company** (HMAC,
giống cơ chế `mintGatewayToken` của kiro). Mọi request mang `companyId` trong token.

### 4.1 API điều phối

| Route | Mô tả |
|---|---|
| `POST /v1/ingest` | Nhận `{documentId, revisionId, title, body, format, folderId?, tags?, source}`; chunk → embed → upsert. Idempotent theo `revisionId`. |
| `POST /v1/ingest/delete` | Xoá mọi chunk của `{documentId}` (hoặc theo filter). |
| `POST /v1/search` | `{query, topK, filter?}` → hybrid retrieve + rerank → `[{chunk, score, documentId, revisionId, snippet, source}]`. |
| `GET /v1/collections` | Trạng thái collection của company (số điểm, model, dim). |
| `GET /healthz` | Qdrant + Infinity reachable. |

### 4.2 Tool face (MCP-compatible) — tái dùng governance có sẵn

paperclip **đã có** governance cho memory connector (`mem0`/`cognee`/… trong
`services/tool-access.ts` + `cognee-connection.ts`). rag-service expose đúng bộ
tool `remember` / `recall` / `search` để agent (và dsh) gọi như một **memory
provider nội bộ**, dùng lại phân loại rủi ro read/write/destructive sẵn có:

- `search` (read) → `/v1/search`
- `remember` (write) → ghi 1 ghi chú tự do vào kho (tùy chọn v1.1)
- `forget` (destructive) → `/v1/ingest/delete`

### 4.3 Chunk & embed

- Chunk markdown theo heading + cửa sổ ~512–800 token, overlap ~15%.
- Embed qua Infinity (`POST /embeddings`, model `bge-m3`), lấy **dense + sparse**.
- Rerank qua Infinity (`POST /rerank`, model `bge-reranker-v2-m3`): retrieve top ~50
  → rerank → giữ top ~5–8.

## 5. Qdrant — thiết kế collection

- Một collection cho tất cả công ty, **phân tách bằng payload** `companyId`
  (index payload để filter nhanh), KHÔNG tách collection theo công ty (dễ quản lý,
  Qdrant filter đủ nhanh). Mọi query **bắt buộc** kèm filter `companyId`.
- Vector: **named vectors** — `dense` (cosine, dim theo bge-m3) + `sparse`
  (bge-m3 sparse) → hybrid bằng Qdrant Query API (prefetch dense + sparse → RRF fusion).
- Payload mỗi điểm:
  `{ companyId, documentId, revisionId, folderId?, source, title, chunkIndex,
     chunkText, tags?, createdAt }`.
- Xoá theo `documentId` khi document bị xoá; upsert đè theo `revisionId` khi đổi.

## 6. paperclip — phía control plane

### 6.1 Tái dùng (không làm lại)

`documents`, `document_revisions`, `folders`, `document_memberships`,
`assets` (file upload). Second Brain là **view tập trung** trên các bảng này +
trạng thái RAG.

### 6.2 Schema mới (Drizzle; theo workflow `doc/DATABASE.md`)

- `rag_ingest_state`: `{ id, companyId, documentId, revisionId, status
  (pending|embedding|indexed|failed|stale), error?, chunkCount, model,
  lastIndexedAt }`. Company-scoped, FK `documents` cascade.
- `rag_bindings` (v1 tối giản, theo `memory-service-surface-api.md`):
  `{ companyId, provider (mặc định "builtin-rag"), config, isDefault }` — chừa chỗ
  cho binding per-agent về sau.
- `rag_usage_events`: `{ companyId, op (ingest|search), chunkCount?, tokens?,
  latencyMs, runId?, agentId?, createdAt }` cho cost/latency visibility.

### 6.3 Service + điều phối

- `server/src/services/rag/` (module riêng theo rule "behavior with its owning module"):
  - client gọi rag-service (base URL + token per-company qua env + mint).
  - hook khi document/revision thay đổi (create/update/delete) → enqueue ingest →
    gọi rag-service → cập nhật `rag_ingest_state`.
  - search service cho UI (kèm company-access check + activity log như mọi route).
- Routes `server/src/routes/rag.ts`:
  `/companies/:companyId/knowledge/search`, `/documents`, `/reindex`,
  `/ingest-state` — đều check company access + log mutation (AGENTS.md §8).

### 6.4 Contracts đồng bộ

Theo AGENTS.md §2: cập nhật `packages/db` (schema+export), `packages/shared`
(types/validators), `server` (routes/services), `ui` (api client + page).

## 7. UI — trang "Knowledge" (Second Brain)

- Route mới `/knowledge` + mục sidebar (icon `Brain`/`Library`), lazy như
  `Integrations`.
- Bố cục: cây **folders** (trái) · danh sách document + trạng thái ingest (giữa) ·
  ô **semantic search** nổi bật, kết quả hiện **snippet + nguồn + điểm**.
- Hành động: upload file → tạo document/asset → tự ingest; nút **Re-index**; filter
  theo tag/nguồn/trạng thái.
- Tuân `DESIGN.md` (token-only, form footer). Tận dụng component document/annotation sẵn có.

## 8. dsh integration (inject vào run)

- Trong adapter `deepseek_harness` (và dạng dùng chung cho adapter khác): trước khi
  spawn, nếu agent bật "knowledge", gọi `rag-service /v1/search` với `companyId`
  của run + câu task → lấy top chunk → ghép vào **instructions bundle**
  (`supportsInstructionsBundle` đã có) dưới một mục "Relevant knowledge" kèm nguồn.
- Hoặc expose tool `search` để dsh **tự gọi giữa run** (agentic retrieval) — ưu tiên
  cách này nếu profile dsh cho phép tool; fallback là inject tĩnh đầu run.
- Log `rag_usage_events` với `runId`/`agentId` để quy chi phí.

## 9. Company-scoping & bảo mật

- Mọi điểm Qdrant mang `companyId`; mọi query **bắt buộc** filter `companyId`
  (fail-closed nếu thiếu). Không chia sẻ chéo công ty (AGENTS.md §5.1).
- Token rag-service per-company, TTL ngắn, HMAC; secret qua env (không commit).
- rag-service là service tách biệt (giống kiro-gateway) → không link license chéo.

## 10. Vận hành (Docker, Windows)

`docker-compose` thêm 2 service (cạnh `paperclip-postgres`):

- `qdrant` (ví dụ cổng 6333/6334), volume bền.
- `infinity` (CPU image) load `BAAI/bge-m3` + `BAAI/bge-reranker-v2-m3`, cổng ví dụ 7997.

Env mới (paperclip + rag-service):

```ini
RAG_SERVICE_URL=http://127.0.0.1:8900
RAG_SERVICE_SECRET=<hmac secret>            # paperclip mint token per-company
QDRANT_URL=http://127.0.0.1:6333
INFINITY_URL=http://127.0.0.1:7997
RAG_EMBED_MODEL=BAAI/bge-m3
RAG_RERANK_MODEL=BAAI/bge-reranker-v2-m3
```

Lần đầu Infinity tải model (vài GB) → cold start chậm; sau đó cache. CPU-only nên
ingest hàng loạt nên chạy nền, có hàng đợi + backoff.

## 11. Kế hoạch theo pha

1. **Hạ tầng**: docker-compose cho Qdrant + Infinity; smoke test embed + rerank + upsert/query.
2. **rag-service khung (TS)**: HTTP + token per-company + client Qdrant/Infinity; `/healthz`, `/collections`.
3. **Ingest pipeline**: chunk markdown → embed (dense+sparse) → upsert; `/v1/ingest`, `/v1/ingest/delete`; idempotent theo `revisionId`.
4. **Search**: hybrid (RRF) + rerank; `/v1/search`.
5. **paperclip db+service**: `rag_ingest_state`/`rag_bindings`/`rag_usage_events`; hook document-change → ingest; search service + routes (company-access + activity log).
6. **UI Knowledge**: trang Second Brain + sidebar + upload + trạng thái + semantic search.
7. **dsh inject**: retrieve đầu run + inject instructions bundle (và/hoặc tool `search`); usage log.
8. **Verify**: xem §12.

## 12. Verification

- Test ingest idempotent (cùng `revisionId` không nhân đôi điểm), xoá sạch khi xoá document.
- **Company-scope không rò rỉ**: query công ty A không bao giờ trả chunk công ty B (test bắt buộc).
- Chất lượng retrieval tiếng Việt: bộ truy vấn nhỏ có nhãn, nối tiếp rubric `doc/SEARCH.md`
  (MRR/nDCG@k) — nhưng cho semantic, không chỉ lexical.
- E2E: tạo 1 document → ingest → hỏi agent → xác nhận agent dùng đúng context (có nguồn).
- `pnpm verify` + typecheck + build; UI token gate. Theo AGENTS.md §7.

## 13. Câu hỏi còn mở

- rag-service nên là service HTTP thuần, hay cũng đăng ký như **MCP server** để dsh
  gọi qua lớp MCP sẵn có của cả hai bên? (nghiêng: HTTP + tool face MCP-compatible).
- Ngưỡng tự re-index: mọi revision, hay chỉ khi body đổi > X%?
- Upload nhị phân (PDF/docx) trong v1 hay v1.1? (v1: markdown/text trước; PDF → cần
  bước extract text, thêm sau).
