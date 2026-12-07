# DeepSeek Harness (dsh) ↔ Paperclip — vòng đời task còn dang dở (#2)

> Ngày: 2026-12-05. Ghi lại để lần sau trace tiếp. Phần sandbox/workspace và kết nối
> gateway đã xong; phần "agent làm xong → báo kết quả → đóng task" CHƯA xong.

## 1. Bối cảnh & kiến trúc

Adapter `deepseek_harness` (paperclip) chạy DeepSeek Harness CLI (`dsh`) ở chế độ
headless, định tuyến lời gọi model qua **kiro-gateway** (OpenAI-compatible) → Kiro.

Chuỗi gọi:
```
Paperclip heartbeat → adapter deepseek_harness.execute()
  → spawn `dsh --profile headless --patch <overlay> "<prompt>"`
  → dsh (profile headless) định tuyến model qua pi-ai → kiro-gateway (192.168.0.105:8000) → Kiro
```

Cấu hình runtime hiện tại (tạm đặt ngoài repo, nên chuyển vào repo sau):
- Wrapper `dsh` cho Paperclip gọi: `C:\dv\dsh.cmd`
  (node tuyệt đối + `TSX_TSCONFIG_PATH` + tự set PATH; chạy dsh từ source qua tsx).
- Overlay định tuyến + quyền: `C:\dv\kiro-gateway.patch.yml`
  (route pi-ai `openai-completions` đọc `PAPERCLIP_DSH_GATEWAY_URL` + `KIRO_GATEWAY_API_KEY`;
   preset quyền tùy biến `autonomous-workspace`).
- `paperclip/.env`: `PAPERCLIP_DSH_GATEWAY_URL=http://192.168.0.105:8000/v1`,
  `PAPERCLIP_DSH_GATEWAY_API_KEY=12345678`, `RAG_SERVICE_URL=http://192.168.0.105:8900`,
  `RAG_SERVICE_SECRET=change-me`. (Lưu ý: gateway ở cổng **8000**, 8900 là rag-service.)
- Agent `DSH Kiro` (org NEWCORE, slug `NEW`): `command=C:\dv\dsh.cmd`,
  `model=claude-sonnet-4.6`, `promptTemplate={{context.paperclipIssue.description}}`.

## 2. Phần ĐÃ XONG (hoạt động, đã kiểm chứng)

- **Connect deepseek**: model picker liệt kê đúng catalog Kiro; "Run test" PASS
  (CLI executable + gateway reachable, 13 models).
- **Chạy task end-to-end**: run `succeeded`, dsh gọi Kiro qua gateway, có phản hồi thật.
- **Sandbox + workspace cô lập**: adapter chạy dsh trong `executionWorkspace.cwd`
  (thư mục isolated của từng run, hoặc worktree project có repo), **không** còn chạy
  trong `paperclip/backend`. dsh tự ghi file `dsh-proof.txt` / `test.txt` **bên trong**
  workspace, không rò ra ngoài → sandbox đúng.
- **Quyền sạch**: preset tùy biến `autonomous-workspace` = `sandbox: workspace-write`
  + `approval: never` (tự chủ nhưng vẫn giới hạn ghi trong cwd); hết cảnh báo
  "composed sandbox and approval defaults match no preset".

### Thay đổi code đã áp dụng (giữ lại)
- `packages/adapter-utils/src/types.ts`: thêm `executionWorkspaceCwd?: string` vào
  `AdapterExecutionContext`.
- `backend/src/services/heartbeat/runtime-execution.ts`: truyền
  `executionWorkspaceCwd: executionWorkspace.cwd` vào lời gọi `adapter.execute(...)`.
- `backend/src/adapters/deepseek-harness/execute.ts`:
  `cwd = config.cwd || ctx.executionWorkspaceCwd || process.cwd()`;
  `DEFAULT_PROMPT_TEMPLATE = "{{context.paperclipTaskMarkdown}}"`.
- `backend/src/adapters/deepseek-harness/index.ts`: thêm field `cwd` (override) vào
  config schema; default `promptTemplate` → `{{context.paperclipTaskMarkdown}}`; cập nhật doc.

## 3. VẤN ĐỀ CÒN LẠI (#2): agent làm xong nhưng không báo kết quả / không đóng task

### Triệu chứng
Sau khi agent làm xong việc (ví dụ tạo file thành công), feed của task hiển thị
câu chào lặp lại:
> "It looks like your message came through empty. What can I help you with?"

và có message hệ thống:
> "Paperclip exhausted the bounded original-owner disposition repair without a durable
> source-state change. Terminal reason: `unchanged_source_state_exhausted`.
> Recovery owner: board."

→ Nhìn như agent "không làm theo yêu cầu", dù thực tế **file đã được tạo đúng**.

### Gốc rễ (đã xác định)
Chạy `dsh` **trực tiếp** (bỏ qua Paperclip) vẫn tái hiện: trong **một** lần chạy
headless có 2 lượt:
1. Lượt 1: hiểu task → thực thi (tạo file) → OK.
2. Lượt 2: model nhận **"empty placeholder message"** → chào hỏi.

Vì tái hiện cả khi gọi dsh trực tiếp ⇒ **KHÔNG phải lỗi adapter hay Paperclip**, mà ở
**cách dsh ↔ kiro-gateway xử lý lượt tiếp theo sau tool-call**. kiro-gateway là bản
giả lập OpenAI có `FAKE_REASONING` + MCP tool emulation (xem `kiro-gateway/.env.example`),
nhiều khả năng chính nó sinh ra lượt tiếp nối rỗng sau tool-call.

Hệ quả phía Paperclip: câu chào bị ghi nhận làm "kết quả", task không được đánh dấu
hoàn thành → `disposition-repair` thử lại vài lần → "recovery needed (board)".

### Bằng chứng / cách trace lại
- Log stderr direct run: `C:\dv\perm.err` — thấy 2 block "dsh: reasoning:", block 2 nói
  "The user sent an empty placeholder message."
- File được tạo thật: `C:\Users\ADMIN\.paperclip\instances\default\isolated-workspaces\<company>\<issue|run>\dsh-proof.txt` (hoặc `test.txt`).
- Feed task NEW-14 (org NEW): 3 message chào + 1 message hệ thống recovery.
- Lệnh tái hiện trực tiếp (PowerShell/Git Bash), cwd = thư mục trống bất kỳ:
  ```sh
  D="C:/Users/ADMIN/Documents/source/deepseek-harness-master/deepseek-harness-master/deepseek-harness"
  cd <thư-mục-trống>
  export DSH_HOME=/c/dv/dsh-home-x PAPERCLIP_DSH_GATEWAY_URL=http://192.168.0.105:8000/v1 \
         KIRO_GATEWAY_API_KEY=12345678 TSX_TSCONFIG_PATH="$D/tsconfig.json"
  node --import "file:///$D/node_modules/tsx/dist/loader.mjs" "$D/apps/cli/src/bin.ts" \
       --patch C:/dv/kiro-gateway.patch.yml --profile headless \
       "Create a file test.txt with content OK. Then stop."
  # → test.txt được tạo, nhưng stdout cuối là câu chào (lượt 2 rỗng).
  ```

## 4. Hai hướng cần làm để "hoàn thiện"

**(A) Dẹp lượt-2 rỗng ở tầng dsh ↔ kiro-gateway** *(nhiều khả năng sửa ở gateway)*
- Bật log gateway trên 192.168.0.105 (`LOG_LEVEL=DEBUG`, `DEBUG_MODE=all`) và xem
  payload lượt sau tool-call: sau khi model gọi tool, gateway trả về / yêu cầu lượt
  tiếp theo như thế nào; có chèn message rỗng không.
- Nghi ngờ tương tác giữa `FAKE_REASONING` / tool emulation của gateway với giao thức
  tool-call nhiều lượt của pi-ai (dsh). So sánh với một provider OpenAI-thật để khoanh vùng.
- Tạm thời: nếu task không cần tool (hỏi-đáp) thì không gặp lượt-2? → KHÔNG, hỏi-đáp
  thuần cũng chào ở lượt 2 ("Hey I'm Kiro"). Nên đây là hành vi hệ thống, cần sửa gốc.

**(B) Để agent tự đóng task trong Paperclip** *(làm trong repo paperclip)*
- Hiện adapter đã cấp `runtimeTools` qua env (`buildRuntimeToolsEnv`,
  `runtimeToolDelivery: "environment"`), nhưng **profile dsh chưa mount MCP client**
  trỏ tới endpoint Paperclip để model gọi được (post kết quả / set status done).
- Cần: thêm vào overlay dsh một MCP server trỏ `runtimeTools.mcpEndpoint` +
  `runtimeTools.bearerToken` (adapter truyền sẵn), và prompt hướng dẫn agent dùng công cụ
  đó để báo kết quả + đóng issue. Tham khảo cách native adapter nhận MCP:
  `backend/src/services/heartbeat/runtime-execution.ts` (`runtimeMcpServers`,
  "Paperclip connections" / "Paperclip projects").
- Khi agent đóng được task, `disposition-repair` sẽ không còn "unchanged_source_state".

## 5. Con trỏ mã nguồn liên quan

- Adapter: `backend/src/adapters/deepseek-harness/{index,execute,models,test}.ts`
- Execute context (cwd workspace): `packages/adapter-utils/src/types.ts` (`executionWorkspaceCwd`),
  `backend/src/services/heartbeat/runtime-execution.ts` (truyền `executionWorkspace.cwd`, gọi `adapter.execute` ~dòng 899).
- headless runner dsh (vòng lặp lượt): `deepseek-harness/packages/bundle/headless/src/index.ts` (`run()`).
- Permission presets dsh: `deepseek-harness/packages/interaction/permission-presets/src/index.ts`.
- Recovery/disposition: `backend/src/services/recovery/disposition-repair.ts`.
- Khóa context task: `backend/src/services/heartbeat/task-context.ts`
  (`paperclipTaskMarkdown`, `paperclipTaskMarkdownCompact`, `paperclipIssue`, …).
- Gateway (giả lập OpenAI, fake reasoning, MCP emulation): `kiro-gateway/.env.example`,
  `kiro-gateway/main.py`.

## 6. Việc dọn dẹp / lưu ý khi tiếp tục

- Chuyển `C:\dv\dsh.cmd` và `C:\dv\kiro-gateway.patch.yml` vào trong repo (vd
  `paperclip/integrations/dsh/`) để versioned, thay vì để ở `C:\dv`.
- Backend dev chạy trực tiếp bằng `node_modules/.bin/tsx src/index.ts` trong `backend/`
  với `DATABASE_URL=postgres://paperclip:paperclip@localhost:5433/paperclip` (docker
  `paperclip-postgres`); embedded PG trên máy này hỏng (thiếu VC++ redist).
- Các task test cũ NEW-1..15 (org NEW) chỉ là dữ liệu thử, có thể xoá.
- Nếu gateway báo lỗi `400 oidc.ap-southeast-1.amazonaws.com/token` → credential Kiro
  hết hạn, cần refresh trên máy gateway (192.168.0.105).
