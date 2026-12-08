# AI Native Execution Hub

Monorepo gồm **4 cây source** phối hợp để chạy "công ty AI-agent": người dùng tạo *task* / *workflow*, hệ thống điều phối các agent thực thi qua một agent-harness (dsh), các lời gọi model đi qua một gateway (Kiro), và tri thức được bơm vào từ một dịch vụ RAG (Second Brain).

> Tài liệu khảo sát chi tiết (kiến trúc, mô hình dữ liệu, mọi luồng, API, source map, giới hạn): **[`SYSTEM_OVERVIEW.vi.md`](SYSTEM_OVERVIEW.vi.md)**. README này là hướng dẫn **chạy full luồng trên một máy mới** + tóm tắt kiến trúc và luồng từng service.

---

## 1. Bốn service

| Thư mục | Tên | Vai trò | Stack | Port |
| --- | --- | --- | --- | --- |
| [`paperclip/`](paperclip/) | **Paperclip** | Control plane: UI + REST API, quản lý project/agent/task/workflow, điều phối & thực thi (LangGraph), workspace Git, knowledge | Node (pnpm monorepo), React+Vite | **3100** |
| [`deepseek-harness/`](deepseek-harness/) | **dsh** | Agent harness: nhận prompt, chạy agent-loop (tools, sửa file) trong workspace, định tuyến model qua gateway | Node (pnpm monorepo), cordis plugin runtime | CLI (không port cho headless); ACP qua stdio |
| [`kiro-gateway/`](kiro-gateway/) | **Kiro Gateway** | Proxy OpenAI/Anthropic-compatible → Kiro (Amazon Q). Đa tenant: đổi token per-user lấy credential Kiro | Python FastAPI (Docker) | **8000** |
| [`rag-service/`](rag-service/) | **rag-service** | Second Brain: ingest + retrieval (hybrid dense/sparse + rerank) | Node + Qdrant + Infinity | **8900** |

Hạ tầng phụ trợ (Docker): **Qdrant** (vector, `6333`/`6334`), **Infinity** (embedding/rerank `bge-m3` + `bge-reranker-v2-m3`, `7997`), **PostgreSQL** (Paperclip, `5432`/`5433`).

---

## 2. Kiến trúc tổng thể

```mermaid
flowchart TD
    WEB["Trình duyệt"] --> PC["Paperclip (Node backend + UI) :3100"]
    PC -->|spawn tiến trình| DSH["dsh (agent harness)"]
    PC -->|HTTP| RAG["rag-service :8900"]
    PC --> PG[("PostgreSQL")]
    PC --> FILES["Git worktrees + local storage"]
    DSH -->|OpenAI-compatible, bearer token/user| KG["Kiro Gateway :8000"]
    KG -->|"callback /api/internal/kiro/resolve"| PC
    KG --> UP["Kiro upstream (Amazon Q)"]
    RAG --> QD["Qdrant :6333"]
    RAG --> INF["Infinity :7997"]
```

**Luồng tổng thể của một execution** (chi tiết: SYSTEM_OVERVIEW mục 5–8, 14):
1. Người dùng tạo **task** (gắn *workflow* nhiều agent, hoặc *single agent*) và bấm **Run**.
2. Paperclip tạo **run** + snapshot graph, chuẩn bị **Git workspace** của project, rồi chạy graph bằng LangGraph (checkpoint + lease + recovery).
3. Mỗi node agent: Paperclip ghép prompt = *brief* + *working dir* + *transcript bàn giao* + **enrichment** (tri thức RAG + output task phụ thuộc + feedback) + *persona* (BMAD nếu role BMAD) → gọi **dsh**.
4. **dsh** chạy agent-loop (tools, sửa file trong workspace) và định tuyến model qua **Kiro Gateway**; gateway đổi **token per-user** (HMAC ngắn hạn) lấy credential Kiro của đúng user (callback về Paperclip) rồi gọi **Kiro**.
5. Kết quả/evidence ghi lại; transcript tích luỹ sang node sau; node verification/approval gate khi cần.

---

## 3. Yêu cầu máy mới (prerequisites)

| Thành phần | Yêu cầu |
| --- | --- |
| **Node.js** | `^24.22.3 \|\| >=26.13.1` (giao của yêu cầu dsh + Paperclip; dsh **bắt buộc** đúng range này). |
| **pnpm** | Qua corepack (`corepack enable`). Paperclip & dsh là pnpm monorepo. |
| **Docker Desktop** | Cho Kiro Gateway, Qdrant, Infinity (và tuỳ chọn PostgreSQL). |
| **Git** | dsh thao tác trên Git worktrees; Paperclip tạo workspace cục bộ bằng git. |
| **PostgreSQL** | Dùng ngoài (khuyến nghị), hoặc embedded của Paperclip. |
| **Python 3.10+** | Chỉ cần nếu chạy Kiro Gateway **không** qua Docker. |
| **Tài khoản Kiro** | Đăng nhập Kiro Desktop → sinh file credential (xem §4.2). Model khả dụng phụ thuộc tier (free/paid). |
| **Ổ đĩa/RAM** | Infinity tải model vài GB lần đầu (~5–15'); cần CPU/RAM đủ. |

---

## 4. Chạy full luồng — từng service

> Thứ tự khuyến nghị: **Kiro Gateway → rag-service → dsh (build) → Paperclip**. Mỗi service có file chạy riêng; **chưa có** một `docker compose` duy nhất dựng cả 4.

### 4.1. Kiro Gateway (`kiro-gateway/`)
```bash
cd kiro-gateway
cp .env.example .env          # đặt PROXY_API_KEY (tự đặt), trỏ Kiro credentials
docker compose up -d          # http://localhost:8000  (health: /health)
docker compose logs -f
```
- **Credential Kiro**: đặt `KIRO_CREDS_FILE` trỏ file JSON từ Kiro IDE (xem §4.2), hoặc dùng refresh token / kiro-cli SQLite (xem `.env.example`).
- **Chế độ đa tenant cho Paperclip** (một gateway phục vụ nhiều user): bật tenant mode + đặt `PAPERCLIP_KIRO_RESOLVE_URL` (callback về Paperclip, kết thúc `/api/internal/kiro/resolve`) và `PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET` **trùng** với Paperclip. Xem `kiro-gateway/PAPERCLIP_TENANT.md`.

### 4.2. Credential Kiro (một lần)
Đăng nhập **Kiro Desktop/IDE**; token được lưu ở:
```
<home>/.aws/sso/cache/kiro-auth-token.json      # ví dụ Windows: C:\Users\<you>\.aws\sso\cache\kiro-auth-token.json
```
Trỏ gateway vào file này qua `KIRO_CREDS_FILE` (trong Docker: mount thư mục `~/.aws/sso/cache` vào container — xem `docker-compose.yml`, biến `KIRO_CREDS_HOST_DIR`). **Không commit/để lộ file token.**

### 4.3. rag-service (`rag-service/`)  — tuỳ chọn, bật nếu muốn Second Brain
```bash
cd rag-service
docker compose up -d qdrant     # nhẹ, lên ngay (:6333)
docker compose up -d infinity   # nặng: lần đầu tải model vài GB (~5–15'); logs: docker compose logs -f infinity
cp .env.example .env            # đặt RAG_SERVICE_SECRET (phải trùng Paperclip)
pnpm install
pnpm dev                        # tsx watch → http://127.0.0.1:8900  (health: /healthz)
```
Model mặc định: `RAG_EMBED_MODEL=BAAI/bge-m3`, `RAG_RERANK_MODEL=BAAI/bge-reranker-v2-m3` (phải khớp giữa Infinity và rag-service).

### 4.4. dsh — agent harness (`deepseek-harness/`)
```bash
cd deepseek-harness
pnpm install
pnpm build                      # tsx scripts/build.ts  (Paperclip có thể chạy trực tiếp từ source qua DSH_DIR)
```
- Paperclip định vị dsh qua **`DSH_DIR`** (trỏ tới checkout này) hoặc binary `dsh` trên PATH. Direct path chạy `node --import tsx/esm apps/cli/src/bin.ts`; ACP/warm-pool chạy `dsh --profile acp` (xem §6).
- dsh **không** gọi DeepSeek trực tiếp: một patch model-route (sinh lúc chạy) trỏ provider `kiro-gateway` tới `PAPERCLIP_DSH_GATEWAY_URL`.

### 4.5. Paperclip — control plane (`paperclip/`)
```bash
cd paperclip
pnpm install
node scripts/agent-preflight.mjs   # chuẩn bị/kiểm tra worktree
pnpm dev                           # UI + API tại http://localhost:3100
```
- **Database**: đặt `DATABASE_URL` trỏ PostgreSQL ngoài, hoặc để trống dùng embedded. `pnpm dev`/`pnpm dev:once` tự áp migration pending.
- Nối các service qua env (§5). Dừng/liệt kê: `pnpm dev:stop`, `pnpm dev:list`.

---

## 5. Biến môi trường trọng yếu & cách nối service

Các cặp **phải trùng nhau** giữa 2 bên, nếu không callback/verify sẽ fail:

| Biến | Bên dùng | Ý nghĩa |
| --- | --- | --- |
| `PAPERCLIP_DSH_GATEWAY_URL` | Paperclip | URL model gateway (thường kết thúc `/v1`), ví dụ `http://localhost:8000/v1`. |
| `PAPERCLIP_DSH_MODEL` | Paperclip | Model route cho direct DSH path (vd `claude-sonnet-4.5`). |
| `DSH_DIR` | Paperclip | Đường dẫn checkout dsh. |
| `PAPERCLIP_KIRO_GATEWAY_SECRET` | Paperclip | Ký user-token gửi gateway (có fallback signing secret). |
| `PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET` | **Paperclip + gateway** | Xác thực callback — **hai bên phải trùng**. |
| `PAPERCLIP_KIRO_RESOLVE_URL` | gateway | Callback về Paperclip, gồm `/api/internal/kiro/resolve`. |
| `RAG_SERVICE_URL` | Paperclip | Base URL rag-service (vd `http://127.0.0.1:8900`). |
| `RAG_SERVICE_SECRET` | **Paperclip + rag-service** | Ký/verify company token — **phải trùng**. |
| `QDRANT_URL`, `INFINITY_URL` | rag-service | Địa chỉ hạ tầng retrieval. |
| `PAPERCLIP_AGENT_TASK_RAG` | Paperclip | Bật/tắt bơm tri thức RAG vào prompt task (**mặc định bật**, best-effort). |
| `PAPERCLIP_AGENT_TASK_ENGINE` | Paperclip | Chạy agent node qua core issue/heartbeat thay vì direct dsh (mặc định tắt). |
| `PAPERCLIP_DSH_POOL` | Paperclip | Bật warm-pool tái dùng tiến trình dsh (ACP) — mặc định tắt. |
| `PAPERCLIP_PROJECT_WORKSPACE_ROOT` | Paperclip | Nơi tạo repo cục bộ cho project (mặc định `~/.paperclip/project-workspaces`). |
| `PROXY_API_KEY` | gateway | Mật khẩu bảo vệ gateway (tự đặt). |

Danh sách đầy đủ: **SYSTEM_OVERVIEW.vi.md §17.3**. **Không đưa secret thật vào tài liệu/workflow.** User token mặc định TTL ~1 giờ.

---

## 6. Luồng thực thi từng service (tóm tắt)

- **Paperclip** — `start()` → chuẩn bị workspace → LangGraph `StateGraph` (channel `transcript`/`artifacts`, checkpoint + lease) → mỗi node gọi `invoke` (direct dsh, core-engine, hoặc model-call trực tiếp) → verification/approval gate → merge thay đổi + evidence. Nguồn: `agent-task-graph.ts`, `agent-task-runtime.ts`, `agent-task-executor.ts`.
- **dsh** — profile boot (cordis plugin tree) → agent-loop đọc prompt (stdin/arg/ACP) → chạy tools trong `cwd` → gọi model qua provider `kiro-gateway` (patch route) → in kết quả (JSON/ACP). Nguồn: `apps/cli/src/bin.ts`, `profile-boot.ts`, `llm-pi-ai/provider.ts`.
- **Kiro Gateway** — nhận request OpenAI/Anthropic + bearer token → (đa tenant) callback `/resolve` đổi token lấy credential Kiro của user → gọi Kiro upstream → stream/trả về. Nguồn: `main.py`, `paperclip_tenant.py`, `routes_openai.py`, `routes_anthropic.py`.
- **rag-service** — ingest: chunk + embed (Infinity) + upsert Qdrant; retrieval: hybrid dense/sparse + rerank → trả top-k có điểm. Nguồn: `src/ingest.ts`, `src/search.ts`, `src/qdrant.ts`.

Hai cách Paperclip gọi dsh: **direct** (`node tsx bin.ts --profile headless`, mỗi call một tiến trình) và **warm-pool** (`dsh --profile acp` tái dùng qua ACP, bật bằng `PAPERCLIP_DSH_POOL`). Xem SYSTEM_OVERVIEW §7–8.

---

## 7. Kiểm tra nhanh (smoke)

```bash
curl http://localhost:8000/health          # Kiro Gateway
curl http://127.0.0.1:8900/healthz          # rag-service
curl http://localhost:3100/api/health       # Paperclip (status: ok)
```
Tạo **project mới** (tự sinh workspace Git cục bộ) → tạo **task single-agent** hoặc gắn **workflow** → **Run**. Nếu model không trả, kiểm tra tier/entitlement của tài khoản Kiro và `PAPERCLIP_DSH_GATEWAY_URL`.

---

## 8. Ghi chú & cạm bẫy

- **Node version**: dsh rất chặt (`^24.22.3 || >=26.13.1`); Node thấp hơn khiến headless dsh không khởi động được.
- **Model entitlement**: model khả dụng phụ thuộc tier Kiro (free/paid). Live run cần một model được phép; nếu không sẽ lỗi ở bước gọi model dù mọi thứ khác đã nối đúng.
- **Secrets phải trùng**: `*_CALLBACK_SECRET` và `RAG_SERVICE_SECRET` phải giống nhau giữa hai bên. Đổi signing secret Kiro có thể làm credential đã lưu không giải mã được (phải upload lại).
- **Windows**: thường cần pnpm shim trên PATH; long-path (`.npmrc`: `virtual-store-dir`, `git config core.longpaths true`); `script-shell` trỏ Git Bash; embedded PostgreSQL cần VC++ redistributable (hoặc dùng PostgreSQL ngoài, vd `:5433`); symlink cần Dev Mode/admin. Xem lịch sử ghi chú vận hành của dự án.
- **Chưa có compose hợp nhất**: 4 service khởi động riêng; `docker compose` chỉ dựng hạ tầng (gateway / Qdrant+Infinity), còn Node (Paperclip, rag-service, dsh) chạy bằng pnpm.
- Chi tiết kiến trúc, mô hình dữ liệu, mọi luồng, API, source map và **giới hạn đã biết**: xem **[`SYSTEM_OVERVIEW.vi.md`](SYSTEM_OVERVIEW.vi.md)**.
