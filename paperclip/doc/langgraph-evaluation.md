# LangGraph trong Agent-Task Executor — đánh giá trung thực (2026-12-07)

> Tài liệu này đánh giá việc thay **executor tự viết** của module Agent Tasks bằng
> **LangGraph.js (in-process)**, bám đúng mã nguồn và hoàn cảnh của project này —
> không phải quảng cáo LangGraph nói chung. Viết cho người quyết định kỹ thuật.

## 1. Đã thay cái gì

- **Trước:** `backend/src/services/agent-task-executor.ts` chạy workflow bằng một vòng
  `for (const step of steps)` tuần tự. Thứ tự do `orderNodes()` **tuyến tính hoá** đồ thị;
  các node `parallel` / `join` / `condition` **bị `skip`**. Ngữ cảnh giữa các bước là một
  chuỗi `transcript` text nối dồn.
- **Sau:** cùng file, nhưng `execute()` build một **`StateGraph` của LangGraph.js** thẳng
  từ `workflow.graph.edges`. API công khai (`start/list/get/approve/reject`), bảng
  `agent_task_runs` / `agent_task_run_steps`, UI và 4 feature cũ (upstream-context, RAG,
  verify/feedback, auto-orchestrator) **giữ nguyên**. Chạy **in-process** trong backend
  Node/TS hiện tại — không thêm service Python.
- Thêm **Postgres checkpointer** (`@langchain/langgraph-checkpoint-postgres`) để resume
  qua restart; không có `DATABASE_URL` thì fallback `MemorySaver`.

Quyết định của chủ dự án: **LangGraph.js in-process, thay hẳn, không giữ executor cũ.**

## 2. Cái gì THỰC SỰ tốt hơn (bám project)

Xếp theo mức có ích cho chính hoàn cảnh hiện tại:

### 2.1. Checkpoint resume qua restart — lợi ích thật, lớn nhất
Executor cũ: server crash / `dsh` timeout giữa chừng ⇒ **chạy lại từ đầu**, mất output các
bước đã xong. Đây là nỗi đau có thật — log cho thấy run fail ở bước Business Analysis vì
`dsh: TIMEOUT`. LangGraph lưu state sau mỗi node vào Postgres (thread_id = runId); khi boot,
`resumeInterruptedRuns()` quét run `queued/running` và `invoke(null)` để **tiếp từ node đã
xong**. Đây là thứ executor cũ về cơ bản không có.

### 2.2. Node `parallel` / `condition` / `join` cuối cùng chạy thật
Designer đã cho vẽ các node này từ lâu nhưng executor cũ `skip` hết. Dựng graph từ
`edges`, LangGraph tự chạy nhánh song song, chờ join, và route theo nhãn cạnh (`edge.label`).
Workflow vẽ ra cuối cùng mới khớp với cách nó thực thi.

### 2.3. State có reducer thay cho transcript text
Trước: mọi ngữ cảnh nhồi vào một chuỗi phình dần. Sau: state là channel có reducer
(`transcript` concat-reducer, các cờ OR-merge) → nhánh song song ghi đồng thời an toàn, và
có chỗ rõ ràng để mang dữ liệu có cấu trúc giữa các node thay vì parse lại text.

### 2.4. Kiến trúc sẵn cho vòng lặp tự-sửa & mở rộng
Có graph + checkpointer thì về sau làm cycle `verify → dev` (tự sửa N lần) hay streaming
token / tracing là việc "bật thêm", không phải viết lại engine.

## 3. Cái gì KHÔNG tốt hơn / phải trả giá (phần trung thực)

### 3.1. Giá trị thực tế HÔM NAY còn nhỏ
Workflow đang dùng ("PM breaktask": BA → Architect → approval → end) là **tuyến tính**. Với
nó, các tính năng đinh của LangGraph (song song, condition, cycle) **chưa được dùng tới**.
Lợi ích thực sự áp dụng ngay chỉ có **mục 2.1 (resume)**; phần còn lại là **tiềm năng cho
tương lai**, chỉ hiện giá trị khi workflow phức tạp hơn.

### 3.2. Chưa có bằng chứng runtime
Kiro-gateway đang lỗi (OIDC/timeout) suốt phiên làm, nên **chưa chạy live** một run nào qua
graph mới, và **chưa thử thật** kịch bản "kill server giữa run → bật lại → resume". Mọi thứ
mới dừng ở: typecheck sạch + đúng về thiết kế. Chưa chứng minh bằng chạy thật.

### 3.3. Thêm phụ thuộc + mong manh hoá cây dependency
Thêm `@langchain/langgraph`, `@langchain/core`, `@langchain/langgraph-checkpoint-postgres`.
Trong monorepo 452-project này, chỉ việc thêm `pg` làm direct dep đã khiến `drizzle-orm`
**nhân đôi** (hai biến thể peer) → vỡ type toàn bộ executor; phải gỡ `pg` mới gộp lại. Đây là
rủi ro có thật của việc kéo một hệ sinh thái lớn vào; lần nâng cấp dep sau có thể tái diễn.

### 3.4. Governance vẫn do mình tự giữ
Approval gate, activity log, company-scope, budget… **không phải LangGraph lo** — vẫn là code
của chúng ta trong executor/services. LangGraph chỉ thay phần "đi qua đồ thị".

### 3.5. Resume chỉ bền khi có Postgres
Fallback `MemorySaver` (khi không có `DATABASE_URL`) **không** resume qua restart. Deploy
dùng embedded-postgres mà không set `DATABASE_URL` sẽ mất tính năng đinh này.

### 3.6. Chưa commit, chưa test
Chưa commit. Vitest không chạy được trên máy này (thiếu `backend/src/__tests__/setup-supertest.ts`,
lỗi có sẵn của checkout), nên không có test tự động cho phần thay đổi.

## 4. Kết luận trung thực

- **Có đáng không?** Đáng **như một khoản đầu tư kiến trúc**, không phải vì giá trị tức thời.
  Lợi ích chắc chắn và dùng được ngay chỉ là **resume qua restart** (mục 2.1) — nhưng nó đúng
  là chữa cái đau hiện tại. Phần còn lại (song song/condition/cycle/streaming) là **vốn để
  dành**, chỉ sinh lời khi workflow vượt khỏi dạng tuyến tính.
- **Điểm trừ lớn nhất:** chưa có bằng chứng chạy thật (gateway lỗi) và đã nếm sự mong manh
  dependency. Trước khi tin, cần một lần chạy live + một lần thử resume thật.
- **Nếu chỉ cần một câu:** LangGraph biến engine từ "cây kế hoạch chạy một chiều" thành "một
  runtime đồ thị đúng nghĩa, bền qua restart" — nâng trần năng lực đáng kể, nhưng **trần đó
  phần lớn chưa chạm tới với workflow hiện tại**, và chưa được kiểm chứng bằng chạy thật.

## 5. Việc nên làm tiếp (khi gateway hồi)
1. Chạy live một run end-to-end qua graph mới (xác nhận step-row/UI không đổi).
2. Thử resume thật: kill backend giữa một run → bật lại → xác nhận tiếp từ node dở, không
   chạy lại node đã xong.
3. Thêm một workflow có nhánh song song + một node `condition` để thực sự khai thác LangGraph.
4. Cân nhắc cycle `verify → dev` (tự sửa theo feedback) — hiện đang là re-run thủ công.
5. Commit + (nếu dựng được test harness) thêm test cho `execute()` graph path.
