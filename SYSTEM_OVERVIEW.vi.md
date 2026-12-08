# AI Native Execution Hub — Khảo sát hệ thống hiện tại

> Ngày khảo sát: **08/12/2026** · Múi giờ: **Asia/Bangkok**  
> Nguồn: source code trong workspace `deepseek-harness-master`, Git HEAD `bee35df8`, **bao gồm thay đổi local chưa commit**.  
> Loại tài liệu: **As-is architecture và execution flows**. Đây là mô tả bản code đang có, không phải xác nhận bản production đã triển khai hoặc tất cả đường chạy đã được nghiệm thu.

## Mục lục

1. [Tổng quan và phạm vi](#1-tổng-quan-và-phạm-vi)
2. [Kiến trúc tổng thể](#2-kiến-trúc-tổng-thể)
3. [Các khái niệm và mô hình dữ liệu](#3-các-khái-niệm-và-mô-hình-dữ-liệu)
4. [Các màn hình và hành trình người dùng](#4-các-màn-hình-và-hành-trình-người-dùng)
5. [Workflow và runtime thực thi](#5-workflow-và-runtime-thực-thi)
6. [Flow bắt đầu một execution](#6-flow-bắt-đầu-một-execution)
7. [Flow DSH trực tiếp](#7-flow-dsh-trực-tiếp)
8. [Flow qua core Issue và Heartbeat](#8-flow-qua-core-issue-và-heartbeat)
9. [Profile Kiro theo user](#9-profile-kiro-theo-user)
10. [Context, BMAD và bàn giao giữa agent](#10-context-bmad-và-bàn-giao-giữa-agent)
11. [Approval, clarification và task con](#11-approval-clarification-và-task-con)
12. [Workspace, thay đổi code và artifact](#12-workspace-thay-đổi-code-và-artifact)
13. [Checkpoint, lease và phục hồi](#13-checkpoint-lease-và-phục-hồi)
14. [Knowledge và RAG](#14-knowledge-và-rag)
15. [Theo dõi tiến độ và kết quả](#15-theo-dõi-tiến-độ-và-kết-quả)
16. [API chính](#16-api-chính)
17. [Triển khai và cấu hình](#17-triển-khai-và-cấu-hình)
18. [Giới hạn và điểm cần xử lý](#18-giới-hạn-và-điểm-cần-xử-lý)
19. [Bằng chứng kiểm tra](#19-bằng-chứng-kiểm-tra)
20. [Bản đồ source code](#20-bản-đồ-source-code)

## 1. Tổng quan và phạm vi

Hệ thống hiện tại là một hub tổ chức công việc phát triển phần mềm bằng agent. **Paperclip** quản lý người dùng, company, project, agent, workflow, task và lịch sử thực thi. **LangGraph** điều phối graph của Agent Task. **DeepSeek Harness**, gọi tắt **DSH**, chạy agent có công cụ trong workspace. **Kiro Gateway** chuyển request tương thích OpenAI/Anthropic sang Kiro. **rag-service** cung cấp tìm kiếm tri thức cho company bằng Qdrant và Infinity.

Tên DeepSeek Harness không có nghĩa mọi execution đều gọi model DeepSeek. Trong luồng tích hợp Kiro, DSH chạy agent loop và công cụ, còn request model đi qua Kiro Gateway. Luồng **Direct DeepSeek** là một đường gọi chat riêng.

### 1.1. Bốn cây source chính

| Thư mục | Vai trò trong hệ thống | Công nghệ quan sát được |
| --- | --- | --- |
| `paperclip/` | Control plane, UI, API, workflow execution, governance, evidence | TypeScript, React/Vite, Express, Drizzle, PostgreSQL, LangGraph JS |
| `deepseek-harness/` | Agent runtime, CLI, profile/plugin composition, model provider và tools | TypeScript/Node.js, CLI `dsh`, Cordis, pi-ai provider |
| `kiro-gateway/` | Model gateway độc lập; hỗ trợ tài khoản theo từng user Paperclip | Python, FastAPI, httpx |
| `rag-service/` | Dịch vụ ingest/search tri thức | TypeScript, Express, Qdrant, Infinity |

### 1.2. Quy ước đánh giá

| Nhãn | Ý nghĩa |
| --- | --- |
| **Có code** | Có implementation trong source được khảo sát; chưa mặc nhiên có kiểm chứng thực tế |
| **Đã kiểm tra** | Có kết quả lệnh hoặc test được nêu cụ thể trong mục 19 |
| **Có điều kiện** | Cần cấu hình, dependency, storage hoặc một đường runtime cụ thể |
| **Giới hạn** | Chưa có implementation đầy đủ, có hành vi cần lưu ý, hoặc có kết quả kiểm tra chưa đạt |

Phạm vi khảo sát tập trung vào phần tích hợp phục vụ SDLC: Project → Agent Task → Workflow → Execution → DSH/Kiro → Evidence. Paperclip còn có nhiều subsystem nền như chat, native runner, plugin, billing/budget, provider integration; tài liệu này mô tả vị trí của chúng khi liên quan, không tuyên bố đã audit toàn bộ upstream Paperclip hoặc toàn bộ plugin DSH.

## 2. Kiến trúc tổng thể

### 2.1. Quan hệ giữa các dịch vụ

```mermaid
flowchart TD
    U["Người dùng"] --> UI["Paperclip Web UI"]
    UI --> API["Paperclip Backend"]
    API --> DB["PostgreSQL"]
    API --> LG["Agent Task / LangGraph"]
    LG --> EX["Executor"]
    EX --> DSH["DSH process"]
    EX --> CHAT["Direct chat endpoint"]
    DSH --> KG["Kiro Gateway"]
    KG --> KIRO["Kiro API"]
    KG -->|"Resolve user token"| API
    API --> RAG["rag-service"]
    RAG --> QD["Qdrant"]
    RAG --> INF["Infinity CPU"]
    LG --> ST["StorageService"]
```

Các mũi tên biểu diễn phụ thuộc và trao đổi request; không biểu diễn vị trí máy vật lý. DSH có thể thao tác file, chạy lệnh và công cụ theo profile đã nạp. Gateway chỉ phục vụ API model, không thay DSH chạy lệnh Git hoặc test trong repository.

### 2.2. Trách nhiệm từng lớp

| Lớp | Sở hữu | Không nên suy diễn từ lớp này |
| --- | --- | --- |
| Product/UI | Specification, workflow designer, profile, execution inspection | Có nút trên UI không chứng minh runtime tương ứng đã chạy được |
| Control plane | Company access, task/run lifecycle, audit, budget admission | Không đồng nghĩa mọi execution đều chạy trên máy dev từ xa |
| Workflow engine | Graph, condition, join, interrupt, checkpoint | Checkpoint không lưu lại một process terminal đang chạy |
| Execution adapter | Tạo prompt, gọi DSH/chat hoặc core issue engine | Agent role không nhất thiết là process/app/account riêng |
| Agent runtime | Model/tool loop trong DSH profile | DSH không phải phần thay thế task lifecycle trong Paperclip |
| Model gateway | Chọn credential user và chuyển đổi API | Không cung cấp workspace hay orchestration SDLC |
| Knowledge plane | Chunk, embedding, retrieval, rerank | RAG không bảo đảm model chỉ sử dụng dữ liệu nội bộ |
| Persistence | Business records, checkpoint, file artifacts, Git bundles | Có database chưa đủ để phục hồi trên máy khác nếu storage không dùng chung |

### 2.3. Hai hệ thực thi cùng tồn tại

```mermaid
flowchart TD
    AT["Agent Task workflow"] --> LG["LangGraph run / step"]
    LG --> MODE{"Đường thực thi"}
    MODE -->|"Mặc định"| LOCAL["Gọi DSH hoặc chat trực tiếp"]
    MODE -->|"Engine mode, node agent"| ISSUE["Core Issue"]
    ISSUE --> HB["Heartbeat run"]
    HB --> AD["Agent adapter"]
    AD --> DSH["DSH"]
    LOCAL --> DSH
```

`agent_tasks` và core `issues` là **hai entity khác nhau**, có bảng và lifecycle riêng. Trong engine mode, một workflow step có thể liên kết tới core issue qua `issueId`, sau đó nhận kết quả từ heartbeat run. `workflows` tối giản thuộc Cases cũng khác với `workflow_definitions` của Workflow Designer.

## 3. Các khái niệm và mô hình dữ liệu

| Khái niệm | Ý nghĩa |
| --- | --- |
| User | Người đăng nhập; có một Kiro profile cá nhân xuyên company |
| Company | Phạm vi tổ chức và phân quyền của phần lớn dữ liệu nghiệp vụ |
| Project | Gom task và các cấu hình workspace/repository |
| Agent | Danh tính agent trong Paperclip: tên, role, adapter, cấu hình runtime |
| Kiro profile | Credential cá nhân dùng để gọi provider; tách khỏi Agent |
| Workflow definition | Graph có nodes/edges, trạng thái và lịch sử publish |
| Agent Task | Công việc có specification, input, output, acceptance criteria và workflow |
| Task Run | Một lần chạy task; chụp specification và graph vào execution snapshot |
| Run Step | Một node được materialize thành bản ghi thực thi có output/evidence |
| Core Issue | Đơn vị công việc của engine Paperclip nền |
| Heartbeat Run | Một lượt core engine gọi agent/adapter |
| Knowledge document | Nội dung tri thức, metadata và trạng thái indexing |

### 3.1. Quan hệ dữ liệu chính

```mermaid
erDiagram
    USER ||--o| KIRO_PROFILE : owns
    COMPANY ||--o{ PROJECT : contains
    COMPANY ||--o{ AGENT : contains
    COMPANY ||--o{ WORKFLOW_DEFINITION : contains
    PROJECT o|--o{ AGENT_TASK : groups
    WORKFLOW_DEFINITION o|--o{ AGENT_TASK : binds
    WORKFLOW_DEFINITION ||--o{ WORKFLOW_VERSION : publishes
    AGENT_TASK ||--o{ TASK_RUN : executes
    TASK_RUN ||--o{ RUN_STEP : contains
    AGENT o|--o{ RUN_STEP : binds
    RUN_STEP }o--o| CORE_ISSUE : links
    CORE_ISSUE ||--o{ HEARTBEAT_RUN : invokes
    COMPANY ||--o{ KNOWLEDGE_DOCUMENT : contains
```

ERD trên mô tả quan hệ nghiệp vụ; không phải mọi cạnh đều là foreign key vật lý. Ví dụ `dependsOnTaskIds` là mảng UUID trong JSONB; các liên kết provenance cần service kiểm tra company và tính hợp lệ.

### 3.2. Dữ liệu được lưu ở đâu

| Nhóm dữ liệu | Nơi lưu | Chi tiết |
| --- | --- | --- |
| Company, project, agent, task | PostgreSQL | Qua schema Drizzle |
| Graph workflow và lịch sử publish | PostgreSQL | `workflow_definitions`, `workflow_definition_versions` |
| Run và step evidence | PostgreSQL | `agent_task_runs`, `agent_task_run_steps`; snapshot/evidence JSON |
| Graph checkpoint | PostgreSQL checkpointer | `PostgresSaver`; connection do backend truyền hoặc env override |
| Credential Kiro | PostgreSQL | Nội dung file mã hóa AES-256-GCM; unique theo user |
| Code thực thi | Filesystem + Git | Run worktree và step worktree riêng |
| Git bundle, artifact | StorageService | Local disk hoặc S3 provider tùy cấu hình |
| Knowledge source và ingest state | PostgreSQL | Nội dung gốc, hash, trạng thái index |
| Knowledge vectors | Qdrant | Collection dùng chung, payload filter `companyId` |
| Model embedding/reranker | Infinity model cache | Docker volume `hf_cache` |

### 3.3. Specification hiện tại

Task specification có objective, scope, exclude, expected behavior (`expect`), acceptance criteria (`criteria`), verification command (`command`), input references, outputs, outputDescriptions, test cases và questions. `taskBrief()` đưa các trường chính vào prompt, gồm tên attachment và mô tả deliverable.

**Cần phân biệt:** ghi một lệnh trong `spec.command` là cung cấp chỉ dẫn cho execution. Việc đó tự nó chưa tạo bằng chứng rằng shell đã chạy lệnh. Muốn có exit code xác định, cần command node hoặc tool invocation có kết quả được ghi nhận.

## 4. Các màn hình và hành trình người dùng

| Màn hình | Nội dung chính |
| --- | --- |
| Projects / Project Detail | Project, repository/workspace, danh sách và tiến độ task |
| Agents → Agent | Danh sách agent, role, adapter và cấu hình |
| Agent Detail → Skills | Năng lực BMAD theo role: commands, resources, definition; skill thư viện gán thêm và giới hạn runtime |
| Agents → Profile | Một profile Kiro của user hiện tại; upload auth/credential, Test, Disconnect |
| Workflows | Danh sách workflow definition |
| Workflow Designer | Nodes/edges, role/agent/runtime, command, condition, approval, subflow |
| Tasks / Task Detail | Chuẩn bị specification, inputs/outputs, tests và execution |
| Execution Center | Graph, timeline và chi tiết từng node |
| Knowledge | Tạo/sửa tri thức, tổ chức metadata/spaces, index và search |
| Integrations | Kết nối cấp tổ chức như GitLab/Jira |

### 4.1. Hành trình chuẩn bị và chạy task

```mermaid
flowchart TD
    P["Chọn company / project"] --> R["Cấu hình Git workspace"]
    R --> W["Tạo workflow"]
    W --> S["Viết task specification"]
    S --> V{"Đủ input và tiêu chí?"}
    V -->|"Chưa"| S
    V -->|"Đủ"| RUN["Start execution"]
    RUN --> MON["Theo dõi Execution Center"]
    MON --> G{"Cần quyết định con người?"}
    G -->|"Có"| HUMAN["Approve / trả lời / reject"]
    HUMAN --> MON
    G -->|"Không; run đã kết thúc"| OUT["Kiểm tra diff, artifact, verdict"]
```

Đây là hành trình vận hành đề xuất dựa trên các chức năng hiện có. Không phải toàn bộ bước chuẩn bị đã được backend cưỡng chế thành một state machine duy nhất.

## 5. Workflow và runtime thực thi

### 5.1. Semantics các node

| Node | Hành vi hiện có | Điểm cần lưu ý |
| --- | --- | --- |
| `start` / `end` | Điểm vào/ra graph | Start/end của subflow được chuyển thành node trung gian khi expand |
| `agent` | Chạy DSH/chat hoặc core issue engine | Engine mode chỉ áp dụng nhánh node agent |
| `condition` | Model trả về đúng một label của outgoing edge | Label thiếu/trùng hoặc output không khớp làm execution lỗi |
| `parallel` | Cho graph phân nhánh | Mỗi executable step có workspace riêng |
| `join` | Barrier theo các incoming nodes | Không hiểu như một cơ chế join-any hoặc dynamic quorum |
| `verification` | Parse `paperclip:verdict`, yêu cầu `pass: true` | Verdict model và kết quả test command là hai loại evidence khác nhau |
| `command` | Human gate, sau đó chạy shell trong step workspace | Exit code khác 0/không rõ làm thất bại; không tự retry side effect |
| `approval` | LangGraph interrupt chờ human | Phải được quyết định để graph tiếp tục |
| `integration` | Human gate rồi HTTP GET/POST, hoặc command fallback | Chặn redirect; POST có idempotency key; phía nhận vẫn phải thực thi dedup |
| `subflow` | Expand workflow con cùng company và đóng băng graph | Chặn recursion/depth; graph sau expand tối đa 200 nodes |
| `debate` | Hai persona phản biện nhiều vòng rồi tổng hợp | Một node, gọi model nhiều lần; không phải hai worker độc lập |

### 5.2. Runtime hiển thị và runtime chạy được

| Tên/khả năng | Tình trạng theo đường Agent Task |
| --- | --- |
| DeepSeek Harness | Có đường spawn CLI thực tế |
| Direct DeepSeek | Có HTTP chat call; text-only, không cung cấp tool execution tương đương DSH |
| Kiro, Codex, Claude Code, Local Agent trong catalog runtime | Có tên trong contract; danh sách executable runtime hiện công bố DSH và Direct DeepSeek |
| Core adapters khác của Paperclip | Có hệ adapter/native runtime riêng; cần xét từng adapter và cấu hình |
| Dynamic capability matching / agent pool / prefer machine | Có trường/caption trong workflow contract; không đủ bằng chứng để khẳng định đã có dispatcher máy dev trong đường Agent Task này |

`isDshRuntime()` hiện coi runtime trống hoặc tên ngoài nhóm Direct DeepSeek là DSH. Vì vậy một nhãn chưa được hỗ trợ không chứng minh có adapter riêng đang chạy. Trong đường DSH trực tiếp, model thực tế lấy từ `PAPERCLIP_DSH_MODEL` hoặc default của hàm, chưa dùng tham số `node.model` làm model route.

### 5.3. Ví dụ workflow SDLC có nhánh

```mermaid
flowchart TD
    BA["BA: làm rõ yêu cầu"] --> ARCH["Architect: thiết kế"]
    ARCH --> GATE["Human duyệt kế hoạch"]
    GATE --> DEV["DEV: triển khai"]
    DEV --> SPLIT["Parallel"]
    SPLIT --> TEST["Command: chạy test"]
    SPLIT --> REVIEW["Reviewer: review"]
    TEST --> JOIN["Join"]
    REVIEW --> JOIN
    JOIN --> QA["Verification: verdict"]
    QA --> END["End"]
```

Đây là ví dụ để cấu hình bằng node hiện có, **không phải workflow mặc định đã được xác nhận trong database**. Nếu test command thất bại thì run dừng; code hiện tại không tự biến lỗi shell thành một nhánh sửa code rồi lặp lại.

## 6. Flow bắt đầu một execution

### 6.1. Admission và tạo snapshot

```mermaid
sequenceDiagram
    participant UI as Web UI
    participant API as Task API
    participant EX as Executor
    participant DB as PostgreSQL
    participant LG as LangGraph Runtime
    UI->>API: POST /agent-tasks/:id/runs
    API->>API: Kiểm tra company access và input
    API->>EX: start(companyId, actor, taskId)
    EX->>DB: Đọc task, dependency, workflow, agents
    EX->>EX: Budget admission và expand subflows
    EX->>LG: Khởi tạo durable checkpointer
    EX->>DB: Transaction: khóa task row
    EX->>DB: Chặn active run trùng
    EX->>DB: Insert run snapshot và mọi step
    EX->>DB: Persist activity
    EX-->>API: Run queued
    API-->>UI: 201 + run
    EX->>LG: Execute trong nền
```

Snapshot `execution.version = 1` chứa graph đã expand, task title/type/spec, project/repo/branch, checkpoint mode và events. Sau khi tạo run, sửa workflow/spec không viết lại snapshot của run đó.

Một điểm khác biệt quan trọng: snapshot lấy từ **graph hiện tại của workflow definition**, không phải lookup một `workflow_definition_version` bất biến. Đường `start()` đã đọc chưa yêu cầu workflow phải ở trạng thái published. Publish history có tồn tại, nhưng không nên ghi tài liệu rằng mọi run đều pinned theo published version.

### 6.2. State của run

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: Claim lease
    running --> needs_review: Interrupt
    needs_review --> running: Human continuation
    running --> completed: Activated paths hoàn tất
    running --> failed: Execution / verification lỗi
    needs_review --> cancelled: Human reject
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

Task có tập trạng thái riêng: `draft`, `spec_review`, `ready`, `running`, `needs_input`, `needs_review`, `blocked`, `completed`, `cancelled`. Run chờ câu trả lời vẫn là `needs_review`, trong khi task chuyển `needs_input`. Run thất bại thường làm task `blocked`. Đây là mô tả các transition chính, không phải danh sách mọi transition API cho phép.

## 7. Flow DSH trực tiếp

```mermaid
sequenceDiagram
    participant RT as Task Runtime
    participant EX as Executor
    participant DSH as DSH Process
    participant KG as Kiro Gateway
    participant KI as Kiro API
    RT->>EX: invoke(node, context, step workspace)
    EX->>EX: Tạo persona, brief, prior outputs
    EX->>EX: Mint token từ run.createdByUserId
    EX->>EX: Tạo DSH_HOME tạm và gateway patch
    EX->>DSH: node --import tsx/esm ... --profile headless --patch ... --json -
    EX->>DSH: Prompt qua stdin
    DSH->>KG: Model request + Bearer user token
    Note over KG: Resolve profile qua callback ở mục 9
    KG->>KI: Request bằng credential của user
    KI-->>KG: Response / stream
    KG-->>DSH: API tương thích
    DSH-->>EX: JSON events: tool calls, results, final
    EX-->>RT: Content, usage và tool evidence
```

Các đặc điểm đã thấy trong code:

- Setup probe, adapter và direct executor dùng chung launcher: `adapterConfig.dshDir` / `DSH_DIR`, rồi sibling checkout; nếu không có checkout mới dò `dsh` trong PATH. Entry source là `apps/cli/src/bin.ts`; loader `tsx/esm` được resolve thành file URL tuyệt đối nên không phụ thuộc cwd của worktree. Command custom vẫn được ưu tiên.
- Gateway URL lấy từ `PAPERCLIP_DSH_GATEWAY_URL` hoặc alias `KIRO_GATEWAY_URL` trong đường direct executor.
- Thiếu user hoặc gateway URL làm dừng trước khi chạy model; token signing thiếu secret cũng không fallback sang tài khoản chung.
- `DSH_HOME` riêng giúp tách state DSH giữa run. Nó không tự tạo hàng rào OS cho quyền filesystem/network của process.
- Gateway patch cấu hình pi-ai provider `openai-completions` và default model.
- Collector đọc committed events, bỏ reasoning, yêu cầu final output; stdout đơn thuần không đồng nghĩa kết quả hoàn tất.
- Timeout/cancellation có cơ chế kết thúc process tree; Windows dùng `taskkill` cho đường spawn này.

## 8. Flow qua core Issue và Heartbeat

Kích hoạt bằng `PAPERCLIP_AGENT_TASK_ENGINE=1` hoặc giá trị truthy tương ứng.

```mermaid
sequenceDiagram
    participant EX as Task Executor
    participant IS as Core Issue Service
    participant HB as Heartbeat Engine
    participant AD as DSH Adapter
    participant DB as Database / Events
    EX->>IS: Tạo/reuse issue gắn project và step cwd
    EX->>DB: Gắn issueId vào run step
    EX->>HB: Queue assignment wakeup
    HB->>HB: Admission, workspace, runtime preparation
    HB->>AD: execute với responsibleUserId của persisted run
    AD->>AD: Mint user token, gateway patch, DSH_HOME
    Note over AD: Spawn DSH và gọi Kiro Gateway
    AD-->>HB: Result / output / error
    HB->>DB: Persist heartbeat status và events
    loop Mỗi khoảng 5 giây, tối đa khoảng 15 phút
        EX->>DB: Đọc latest heartbeat run của issue
    end
    EX->>DB: Đọc runtime events
    EX-->>EX: Trả output về workflow step
```

Nếu node có `agentId`, engine dùng agent đó; nếu không, executor tìm/tạo agent runner hệ thống tên `Agent Task Runner`, adapter `deepseek_harness`. Việc hiển thị nhiều role node không tự tạo ra nhiều app Kiro Desktop hoặc nhiều account Kiro.

Trong adapter, identity lấy từ `context.responsibleUserId` do heartbeat runtime gán lại từ persisted run. `config.kiroUserId` không còn là nguồn chọn profile. Engine mode giữ được các cơ chế governance/runtime của core Paperclip, nhưng có thêm cầu nối issue/heartbeat và bước chờ kết quả.

## 9. Profile Kiro theo user

### 9.1. Quy tắc dữ liệu và quyền

| Quy tắc | Implementation hiện tại |
| --- | --- |
| Mỗi user tối đa một profile Kiro | Unique index trên `kiro_user_connections.user_id` |
| Save thay profile hiện có | Upsert theo userId |
| Chỉ quản lý profile của mình | Route `/me/kiro/*` lấy user từ actor, không lấy userId từ body |
| Không lưu plaintext | AES-256-GCM; sealing key dẫn xuất từ signing secret của instance |
| UI chỉ nhận metadata | Cờ đã upload, region, account label, status và thời gian verify |
| Upload auth | JSON bắt buộc có `refreshToken` |
| Upload credential | JSON AWS SSO; tùy loại login có thể không cần file thứ hai |
| Test | Gọi refresh endpoint; chọn OIDC nếu có clientId/clientSecret, desktop endpoint nếu không |
| Thay credential | Reset status unverified và thời gian xác minh |
| Disconnect | Xóa connection của user |

### 9.2. Upload và sử dụng profile

```mermaid
sequenceDiagram
    participant UI as Profile UI
    participant PC as Paperclip
    participant DB as Profile Store
    participant GW as Kiro Gateway
    participant KI as Kiro API
    UI->>PC: PUT /me/kiro/connection: authToken, ssoToken
    PC->>PC: Parse và mã hóa
    PC->>DB: Upsert theo userId
    PC-->>UI: Metadata đã lưu
    Note over PC: Execution mint token chứa userId và expiry
    GW->>PC: POST /internal/kiro/resolve + service secret + token
    PC->>PC: Verify callback secret và user token
    PC->>DB: Đọc và giải mã đúng profile
    PC-->>GW: userId + resolved credentials
    GW->>GW: Build/reuse single-user account
    GW->>KI: Refresh / model API
```

Request model từ DSH đến gateway mang user token; callback từ gateway về Paperclip dùng thêm `X-Paperclip-Gateway-Secret`. Không được nhầm callback secret với credential Kiro hoặc user token.

### 9.3. Cách gateway tránh dùng chung tài khoản

```mermaid
flowchart TD
    REQ["Request + token"] --> PC["Callback Paperclip mỗi request"]
    PC --> VALID{"Token và profile hợp lệ?"}
    VALID -->|"Không"| FAIL["Từ chối request"]
    VALID -->|"Có"| HASH["Digest userId + credential contents"]
    HASH --> CACHE{"Account cache còn phù hợp?"}
    CACHE -->|"Có"| ONE["Single-account manager"]
    CACHE -->|"Không"| BUILD["Build account đúng user"]
    BUILD --> ONE
    ONE --> UP["Gọi upstream Kiro"]
```

Cache không dùng prefix token để định danh account; account ID dẫn xuất từ user identity. Callback được thực hiện ngay cả khi account đã cache, nên thay/xóa credential tác động từ request kế tiếp. Request upstream đã bắt đầu có thể vẫn kết thúc.

Tenant mode yêu cầu cả resolve URL và callback secret. Cấu hình một nửa làm lỗi thay vì rơi về shared pool. Tenant mode không khởi tạo tài khoản chung lúc startup. Gateway vẫn giữ chế độ standalone/shared account khi tenant mode không được bật; để phục vụ nhiều user Paperclip phải cấu hình tenant mode ở service đang chạy.

## 10. Context, BMAD và bàn giao giữa agent

### 10.1. Các lớp context

```mermaid
flowchart TD
    SPEC["Frozen task specification"] --> BRIEF["Task brief"]
    PREV["Prior node outputs"] --> CTX["Prompt context"]
    DEP["Upstream task outputs"] --> CTX
    FB["Prior verification feedback"] --> CTX
    RAG["Company knowledge snippets"] --> CTX
    HAND["Structured handoff artifacts"] --> CTX
    BRIEF --> PROMPT["Node prompt"]
    CTX --> PROMPT
    ROLE["Persona + node instructions"] --> PROMPT
```

LangGraph state giữ `transcript`, `choices` và `artifacts`. Output của node trước có thể vào context node sau; condition choice phục vụ routing. Đây là cơ chế bàn giao dữ liệu, không phải một hàng đợi message giữa nhiều máy độc lập.

Compaction được bật bằng `PAPERCLIP_TASK_TRANSCRIPT_MAXCHARS`; giữ các entry gần nhất theo `PAPERCLIP_TASK_TRANSCRIPT_KEEP_RECENT`. Hàm hiện rút gọn bằng header/excerpt, không gọi LLM để tóm tắt ngữ nghĩa và không bảo đảm hard token limit. Output đầy đủ vẫn nằm trong lịch sử run.

`paperclip:handoff` là structured channel song song với transcript. Artifact trong channel này là dữ liệu văn bản có giới hạn số lượng/độ dài; **khác file artifact** đã upload và có SHA-256.

### 10.2. BMAD hiện nằm ở đâu

`paperclip/packages/bmad-catalog` chứa catalog BMAD-METHOD v4: **10 role, 71 file** trong manifest được đọc khi khảo sát. Role gồm `analyst`, `pm`, `architect`, `po`, `sm`, `dev`, `qa`, `ux-expert`, `bmad-orchestrator`, `bmad-master`.

Trong adapter `deepseek_harness/execute.ts`, agent có role khớp catalog sẽ được prepend persona và materialize `.bmad-core` vào cwd. Đây là nội dung phương pháp làm việc và các asset; LangGraph/Paperclip vẫn sở hữu việc điều phối execution.

Đường DSH trực tiếp của Agent Task tạo persona qua `personaFor(node, agentName)`. Không nên mặc định rằng đường này nạp đầy đủ BMAD như adapter. Cũng cần phân biệt role ID của catalog (`dev`, `qa`...) với nhãn workflow (`DEV`, `QA`...); kiểm tra role của agent được bind, không chỉ nhìn caption node.

### 10.3. Debate

Một node debate gọi hai persona luân phiên trong 1–6 vòng rồi gọi persona chính tổng hợp quyết định. Kết quả cuối đi vào transcript và handoff artifact. Nó không cấp hai lease, hai máy hoặc hai Kiro profile riêng.

## 11. Approval, clarification và task con

### 11.1. Human gate

```mermaid
flowchart TD
    NODE["Node đang chạy"] --> KIND{"Loại điểm chờ"}
    KIND --> A["Approval / command / integration"]
    KIND --> Q["Blocking questions"]
    KIND --> R["Recovery authorization"]
    A --> WAIT["Persist waiting + interrupt"]
    Q --> WAIT
    R --> WAIT
    WAIT --> USER{"Quyết định human"}
    USER -->|"Approve / đủ answers"| RESUME["Resume checkpoint"]
    USER -->|"Reject"| CANCEL["Cancel run và task"]
```

Approval/reject/resume route yêu cầu board actor và company access; agent không tự duyệt thay người. Câu trả lời cần đủ số lượng và không để trống. Khi quay lại node để resume, runtime dùng output đã persist nếu công việc đã hoàn tất, tránh lặp tools chỉ để thu câu trả lời.

Verification thất bại không được approve thành success. Người vận hành cần sửa đầu vào/spec hoặc code phù hợp rồi tạo lượt chạy mới; feedback từ run trước được đưa vào context cho run sau theo implementation hiện tại.

### 11.2. Đề xuất task con và tự động lên lịch

```mermaid
flowchart TD
    MODEL["Agent output đề xuất task"] --> PROP["Lưu proposals trên step"]
    PROP --> HUMAN["Human duyệt và chọn execution workflow"]
    HUMAN --> VALID{"Company và DAG hợp lệ?"}
    VALID -->|"Không"| ERROR["Từ chối approval"]
    VALID -->|"Có"| CREATE["Transaction tạo task con"]
    CREATE --> DEP{"Dependency hoàn tất?"}
    DEP -->|"Chưa"| BLOCK["blocked"]
    DEP -->|"Rồi"| READY["ready"]
    BLOCK -->|"Dependency completed"| READY
    READY --> SIGNAL["Scheduling signal"]
    SIGNAL --> LIMIT{"Còn concurrency / budget?"}
    LIMIT -->|"Có"| RUN["Start run"]
    LIMIT -->|"Chưa"| READY
```

Auto-orchestrator được kích hoạt theo event, reconcile một lần lúc start, default concurrency **2/company**, giới hạn cấu hình tối đa 20. Tắt bằng `PAPERCLIP_AGENT_TASK_AUTO_RUN=0`. Đây không phải timer poll nhàn rỗi; tuy nhiên engine bridge có polling heartbeat result, UI có refresh dữ liệu và recovery có deadline timer riêng.

**Giới hạn quan trọng:** auto-orchestrator gọi `executor.start()` với `SYSTEM_ACTOR`. Code tạo run hiện chỉ gán `createdByUserId` khi actor là board. Đường DSH trực tiếp lại cần `run.createdByUserId` để mint token Kiro. Vì vậy đường auto-run theo user Kiro có khoảng trống identity cần xử lý/kiểm thử; không được coi auto-run đa user đã hoàn chỉnh chỉ từ sự tồn tại của scheduler.

## 12. Workspace, thay đổi code và artifact

### 12.1. Cấu trúc tách workspace

```mermaid
flowchart TD
    SOURCE["Project Git repository"] -->|"Resolve base commit"| RUN["Run worktree: codex/task-runId"]
    RUN --> S1["Step worktree A"]
    RUN --> S2["Step worktree B"]
    S1 --> C1["Commit output A"]
    S2 --> C2["Commit output B"]
    C1 --> MERGE["Merge tuần tự vào run branch"]
    C2 --> MERGE
    MERGE --> BUNDLE["Git bundle + SHA-256"]
    BUNDLE --> STORAGE["StorageService"]
```

Repo dự án không bị checkout sang run branch bởi bước tạo worktree này. `prepareTaskWorkspace()` yêu cầu project có local Git workspace, chọn repository theo task context và resolve branch/ref thành commit. Workspace root mặc định là `~/.paperclip/agent-task-workspaces`; có env override.

Mỗi step có worktree/branch riêng. Sau khi agent chạy, runtime capture thay đổi, tạo local commit nếu cần và merge vào run branch theo merge queue. Xung đột làm dừng execution, giữ workspace để kiểm tra. **Không có auto-push hoặc auto-merge vào nhánh chính** trong đường code này.

Git worktree tách working directory nhưng vẫn chia sẻ repository metadata và quyền của process host. Không nên mô tả đây là sandbox bảo mật tương đương container hoặc VM.

### 12.2. Evidence và giới hạn kích thước

| Evidence | Nội dung |
| --- | --- |
| Changes | File list, diff, head commit, thời điểm capture |
| Command | Command thực tế, stdout/stderr, exit code, thời điểm bắt đầu/kết thúc |
| Tool calls | Tên tool, input/output và thời gian từ DSH events |
| Artifacts | File bytes qua storage, object key, hash, byte size |
| Workspace snapshot | Git bundle, SHA-256, storage provider và branch |
| Runtime | Machine, cwd, runtime, attempts, underlying issue/events |

Portable bundle tối đa **128 MiB**; artifact tối đa **20 MiB/file**, tối đa **100 file/step** theo implementation đã khảo sát. Download artifact qua API kiểm tra company scope và hash. Không mặc định toàn bộ input attachment đã được tự materialize thành file local: `taskBrief()` hiện đưa input references vào prompt, khả năng tải/đọc còn phụ thuộc runtime/tools.

## 13. Checkpoint, lease và phục hồi

### 13.1. Kiểm soát một worker sở hữu run

```mermaid
sequenceDiagram
    participant W as Execution Worker
    participant DB as Run Database
    participant CP as Checkpointer
    participant ST as Workspace Storage
    W->>DB: Claim queued/running nếu lease trống hoặc hết hạn
    DB-->>W: leaseOwner UUID, lease 60 giây
    W->>CP: Load graph state theo thread_id = runId
    W->>ST: Restore bundle nếu chuyển machine
    loop Trong execution
        W->>DB: Renew lease mỗi 15 giây
        W->>DB: Persist step theo lease owner
        W->>CP: Graph checkpoint
    end
    W->>DB: Settle run và release lease
```

Lease dùng thời gian PostgreSQL để giảm lệch đồng hồ host. Nếu renew không còn owner hoặc lỗi, worker đánh dấu mất lease và abort. Step writes quan trọng có điều kiện ownership để worker cũ không công bố kết quả cạnh tranh.

### 13.2. Phân loại phục hồi

```mermaid
flowchart TD
    BOOT["Server startup recovery"] --> RUNS["queued/running và lease deadline"]
    RUNS --> CP{"Có checkpoint hợp lệ?"}
    CP -->|"Không / legacy"| FAIL["Dừng; yêu cầu run mới hoặc sửa persistence"]
    CP -->|"Có"| WS{"Workspace khả dụng?"}
    WS -->|"Máy khác"| RESTORE["Restore verified Git bundle"]
    WS -->|"Cùng máy"| STEP["Đọc trạng thái step"]
    RESTORE --> STEP
    STEP --> DONE{"Đã completed?"}
    DONE -->|"Có"| REUSE["Dùng kết quả đã lưu"]
    DONE -->|"Có thể dở side effect"| HUMAN["Chờ human recovery confirmation"]
    HUMAN --> CONT["Tiếp tục theo checkpoint"]
    REUSE --> CONT
```

Backend truyền resolved database connection vào task checkpointer, kể cả embedded database. `PAPERCLIP_AGENT_TASK_CHECKPOINT_URL` có thể override. Nếu setup PostgreSQL thất bại, run dừng `CHECKPOINT_UNAVAILABLE`; không lặng lẽ đổi sang memory.

Memory mode chỉ cho phép khi không có connection và bật rõ `PAPERCLIP_AGENT_TASK_ALLOW_VOLATILE=1`. Run cũ không có snapshot version phù hợp gặp `LEGACY_RUN_REQUIRES_NEW_RUN` khi thực thi/recovery.

**Giới hạn:** checkpoint + lease + Git bundle không chứng minh external side effect exactly-once. Khi worker chết giữa HTTP POST hoặc command có side effect, cần human xác minh trước khi retry. Chuyển máy yêu cầu PostgreSQL dùng chung, storage truy cập được, worker tương thích và credential hợp lệ. Local disk riêng từng máy không đáp ứng điều kiện đó. Ca test restore bundle hiện còn chưa đạt trong khảo sát; xem mục 19.

## 14. Knowledge và RAG

### 14.1. Ingest tri thức

```mermaid
sequenceDiagram
    participant UI as Knowledge UI
    participant PC as Paperclip
    participant RAG as rag-service
    participant INF as Infinity
    participant QD as Qdrant
    UI->>PC: Tạo/sửa document
    PC->>PC: Lưu source, content hash và ingest state
    PC->>RAG: /v1/ingest + per-company token
    RAG->>QD: Kiểm tra revision đã index
    RAG->>RAG: Chunk Markdown
    RAG->>QD: Xóa points cũ của document trong company
    RAG->>INF: Embed chunks
    INF-->>RAG: Dense vectors
    RAG->>QD: Upsert vectors + metadata
    RAG-->>PC: indexed / skipped / empty
    PC->>PC: Cập nhật indexed hoặc failed
```

Paperclip phát ingest nền sau khi lưu document. rag-service bỏ qua revision đã index nếu không force. Đường thay revision xóa points cũ trước khi embed/upsert, nên nếu embedding thất bại có thể mất index cũ cho tới khi reindex thành công. Đây chưa phải thay revision atomic bằng version swap.

### 14.2. Retrieval vào execution

```mermaid
flowchart TD
    QUERY["Title + objective + scope"] --> TOKEN["Company HMAC token"]
    TOKEN --> RAG["rag-service search"]
    RAG --> EMB["Infinity embedding"]
    EMB --> SEARCH["Qdrant dense search + company filter"]
    SEARCH --> RERANK["Infinity reranker"]
    RERANK --> TOP["Top-K snippets"]
    TOP --> PROMPT["Node context"]
```

Stack hiện tại là **dense retrieval + rerank**, không phải hybrid dense+sparse đã hoàn thiện. Embedding mặc định `BAAI/bge-m3`, 1024 chiều; reranker `BAAI/bge-reranker-v2-m3`, chạy CPU trong Infinity. Sparse/hybrid được nhắc như hướng tiếp theo trong README, không xuất hiện trong đường `searchKnowledge()` đã khảo sát.

Company ID lấy từ token, payload filter được thêm vào query/delete. Đường Agent Task lấy tối đa 5 hit, timeout khoảng 8 giây cho enrichment, và có thể tiếp tục khi RAG lỗi. Adapter DSH cũng có RAG injection tùy `config.knowledge`; hai lớp này có thể cùng được bật, cần tránh context trùng lặp.

RAG hiện không enforce chính sách “chỉ được dùng dữ liệu nội bộ”. Model vẫn có kiến thức nền và runtime có thể có công cụ khác. Nếu xóa document nhưng lời gọi xóa vector thất bại, Paperclip hiện bỏ qua lỗi remote delete trước khi xóa record; cần cơ chế reconcile để tránh vector mồ côi.

## 15. Theo dõi tiến độ và kết quả

Execution Center trình bày graph và timeline, chọn node để xem **Inputs, Outputs, Changes, Verification, Artifacts, Runtime**. Nguồn là run/step records và evidence; engine mode có thêm link underlying issue và heartbeat events.

### 15.1. Dữ liệu từ execution đến UI

```mermaid
flowchart TD
    DSH["DSH committed JSON events"] --> COL["Output collector"]
    CMD["Shell / HTTP results"] --> EV["Step evidence"]
    COL --> EV
    HB["Heartbeat events"] --> EV
    EV --> DB["Run / step persistence"]
    DB --> API["Execution API"]
    API --> UI["Execution Center / project tasks"]
```

Token usage chỉ đáng tin khi runtime có ghi đủ; không biết không được hiểu là 0 token hoặc miễn phí. Lớp collector bỏ reasoning khỏi projection, còn tool-call inputs/results và final content được dùng làm evidence.

Project completion đếm task `completed` trên toàn bộ task trong project; task cancelled vẫn trong mẫu số. `lastRunProgress` đếm completed + skipped steps trên tổng steps của latest run, là tiến độ thực thi graph, không phải acceptance của task. Một run thất bại có nhiều step hoàn tất vẫn không làm task thành completed.

## 16. API chính

Các đường Paperclip dưới đây có prefix `/api`. Bảng chọn các API liên quan trực tiếp đến flow khảo sát; không phải OpenAPI toàn hệ thống.

| Nhóm | Method và path | Chức năng |
| --- | --- | --- |
| Tasks | `GET/POST /companies/:companyId/agent-tasks` | List/create task |
| Task | `GET/PATCH /agent-tasks/:id` | Read/update task |
| Runs | `GET/POST /agent-tasks/:id/runs` | List/start execution |
| Run | `GET /agent-task-runs/:id` | Run kèm steps |
| Human | `POST /agent-task-runs/:id/approve` | Approve continuation/proposals |
| Human | `POST /agent-task-runs/:id/reject` | Reject |
| Human | `POST /agent-task-runs/:id/resume` | Answers hoặc recovery confirmation |
| Artifact | `GET /agent-task-runs/:id/steps/:stepId/artifacts/:index` | Verified file download |
| Workflow | `GET/POST /companies/:companyId/workflow-definitions` | List/create definition |
| Workflow | `GET/PATCH /workflow-definitions/:id` | Read/update graph |
| Versions | `GET /workflow-definitions/:id/versions` | Publish history |
| Profile | `GET/PUT/DELETE /me/kiro/connection` | Metadata/save/disconnect profile của user |
| Profile test | `POST /me/kiro/test` | Kiểm tra refresh credential |
| Gateway callback | `POST /internal/kiro/resolve` | Token → đúng user credentials; service authentication |
| Knowledge | `GET/POST /companies/:companyId/knowledge` | List/create document |
| Knowledge | `GET/PUT/DELETE /companies/:companyId/knowledge/:id` | Document CRUD |
| Knowledge | `POST /companies/:companyId/knowledge/:id/reindex` | Reindex |
| Search | `POST /companies/:companyId/knowledge/search` | Company-scoped retrieval |

| Service độc lập | Endpoint tiêu biểu | Auth |
| --- | --- | --- |
| Kiro Gateway | `GET /v1/models`, `POST /v1/chat/completions`, `POST /v1/messages` | User token trong tenant mode |
| rag-service | `POST /v1/ingest`, `POST /v1/ingest/delete`, `POST /v1/search` | Company HMAC token |
| rag-service | `GET /healthz` | Health endpoint không yêu cầu token |

## 17. Triển khai và cấu hình

### 17.1. Mô hình local phù hợp với source đang có

```mermaid
flowchart TD
    subgraph HOST["Windows host"]
        WEB["Browser"] --> PC["Paperclip Node backend + UI"]
        PC --> DSH["Local DSH process"]
        PC --> RAG["Local rag-service Node"]
        PC --> PG["PostgreSQL / embedded PostgreSQL"]
        PC --> FILES["Git worktrees + local storage"]
    end
    subgraph DOCKER["Docker Desktop"]
        KG["Kiro Gateway :8000"]
        QD["Qdrant :6333"]
        INF["Infinity :7997"]
    end
    DSH --> KG
    KG -->|"host.docker.internal"| PC
    RAG --> QD
    RAG --> INF
    KG --> UP["Kiro upstream"]
```

Đây là deployment mapping phù hợp với compose và local spawn paths, không phải kết quả kiểm kê container đang chạy. `rag-service/docker-compose.yml` hiện khởi tạo Qdrant và Infinity; Node rag-service chạy riêng theo scripts. Không tự suy diễn rằng đã có một compose duy nhất khởi động toàn bộ bốn thành phần.

### 17.2. Port và dependency

| Thành phần | Port/default quan sát | Dependency |
| --- | --- | --- |
| Paperclip dev | 3100 theo hướng dẫn phát triển | Node, workspace packages, PostgreSQL, storage |
| Kiro Gateway | 8000 theo compose | Python dependencies, callback Paperclip, Kiro network |
| rag-service | 8900 | Qdrant, Infinity, shared RAG secret |
| Qdrant | REST 6333, gRPC 6334 | Persistent volume |
| Infinity | 7997 | Model cache, CPU/RAM; tải model lần đầu |
| DSH | Process CLI, không cần port riêng cho headless | Checkout/build/profile/plugins và model gateway |

Node version cần chọn theo **giao của requirement các project**: DSH khai báo `^24.22.3 || >=26.13.1`; Paperclip docs yêu cầu Node 24.11+. Runtime Node 24.21.0 ở lần kiểm tra trước chưa đạt engine requirement DSH; việc unit test chạy không chứng minh headless DSH khởi động được.

### 17.3. Biến môi trường trọng yếu

| Biến | Bên dùng | Ý nghĩa |
| --- | --- | --- |
| `DATABASE_URL` | Paperclip | Database ngoài; có thể để backend dùng embedded database theo setup |
| `PAPERCLIP_AGENT_TASK_CHECKPOINT_URL` | Paperclip | Override checkpoint connection |
| `PAPERCLIP_AGENT_TASK_ALLOW_VOLATILE=1` | Paperclip | Opt-in memory checkpoint cho dev khi không có connection |
| `PAPERCLIP_AGENT_TASK_WORKSPACE_ROOT` | Paperclip | Nơi tạo isolated worktrees |
| `DSH_DIR` | Paperclip direct executor | DSH checkout path |
| `PAPERCLIP_AGENT_TASK_ENGINE` | Paperclip | Chọn core issue bridge cho agent nodes |
| `PAPERCLIP_AGENT_TASK_AUTO_RUN` | Paperclip | Bật/tắt auto-scheduler |
| `PAPERCLIP_AGENT_TASK_AUTO_RUN_CONCURRENCY` | Paperclip | Mặc định 2/company |
| `PAPERCLIP_DSH_GATEWAY_URL` | Paperclip | URL model gateway, thường kết thúc `/v1` |
| `PAPERCLIP_DSH_MODEL` | Paperclip | Model route trong direct DSH path |
| `PAPERCLIP_KIRO_GATEWAY_SECRET` | Paperclip | Ký user gateway token; có fallback signing secret theo code |
| `PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET` | Paperclip + gateway | Xác thực callback; hai bên phải trùng |
| `PAPERCLIP_KIRO_RESOLVE_URL` | Gateway | Callback URL Paperclip, gồm `/api/internal/kiro/resolve` |
| `BETTER_AUTH_SECRET` hoặc `PAPERCLIP_TOOL_ACTION_SIGNING_SECRET` | Paperclip | Nguồn sealing key credential Kiro |
| `KIRO_TENANT_CACHE_TTL` | Gateway | TTL account cache, mặc định 300 giây |
| `RAG_SERVICE_URL` | Paperclip | Base URL rag-service |
| `RAG_SERVICE_SECRET` | Paperclip + rag-service | Company token signing/verification; phải trùng |
| `QDRANT_URL`, `INFINITY_URL` | rag-service | Địa chỉ hạ tầng retrieval |
| `RAG_EMBED_MODEL`, `RAG_RERANK_MODEL` | RAG/Infinity | Tên embedding/rerank model cần đồng bộ |
| `PAPERCLIP_AGENT_TASK_RAG` | Paperclip | RAG enrichment của Agent Task; mặc định bật best-effort |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODEL` | Direct chat path | Cấu hình plain chat endpoint |

Không đưa secret thật vào tài liệu hoặc workflow node. Đổi signing secret dùng để mã hóa Kiro có thể khiến credential đã lưu không giải mã được và cần upload lại. User token mặc định có TTL một giờ; long-running execution cần tính tới thời điểm token hết hạn.

## 18. Giới hạn và điểm cần xử lý

Các mục dưới là kết quả đọc source/kiểm tra, không phải thay đổi code được thực hiện trong lần viết tài liệu này.

| Ưu tiên | Điểm quan sát | Tác động / việc cần làm |
| --- | --- | --- |
| Cao | Auto-run dùng system actor nhưng direct DSH cần `run.createdByUserId` | Xác định responsible user khi admission, persist identity và kiểm thử task con/auto-run đa user |
| Cao | Chưa xác minh Kiro thật sau thay đổi profile | Chạy hai user đồng thời, upload lại, disconnect, token expiry; kiểm tra cả OpenAI/Anthropic và streaming/non-streaming |
| Cao | Có test restore Git bundle thất bại trong lượt khảo sát | Không tuyên bố cross-machine recovery sẵn sàng; cần chẩn đoán và chạy lại ca acceptance |
| Cao | Source có nhiều thay đổi local chưa commit, migration metadata cũng có thay đổi/xóa | Chốt revision, rà migration chain và kiểm thử trên database disposable trước phát hành |
| Cao | Broad backend typecheck trước đó chưa đạt | Có lỗi `Request.actor` trên nhiều module; cần typecheck theo setup đầy đủ của checkout |
| Cao | Local worktree không phải OS sandbox | Đánh giá quyền process và công cụ thực tế trước khi chạy code không tin cậy |
| Trung bình | Run dùng mutable workflow graph ở thời điểm start | Nếu cần version governance, bind published version ID và snapshot hash |
| Trung bình | Catalog có runtime/assignment chưa tương ứng dispatcher thực | Chỉ công bố runtime đã chạy được; xây worker registry/claim protocol nếu muốn PC1 điều phối PC2 |
| Trung bình | Direct DSH model lấy env, khác metadata node.model | Đồng bộ effective route/model và evidence để UI không báo sai model |
| Trung bình | Direct persona khác BMAD adapter path | Quy định rõ khi nào materialize BMAD và test role mapping |
| Trung bình | `retries` có trong schema nhưng chưa có safe retry engine cho side effects | UI đang vô hiệu retry; không mô tả như tính năng đã hoàn chỉnh |
| Trung bình | RAG ingest xóa index cũ trước khi index mới thành công | Xem xét revision swap hoặc rollback/reconcile |
| Trung bình | Remote vector delete lỗi có thể bị bỏ qua | Bổ sung retry/reconcile theo company/document |
| Trung bình | RAG best-effort, không enforce internal-only | Nếu cần knowledge policy nghiêm ngặt, cần kiểm soát tools/network và admission phù hợp |
| Trung bình | Command/idempotency/checkpoint không tạo exactly-once guarantee | Ngoại hệ thống cần dedup và quy trình đối soát trước recovery |
| Trung bình | Run snapshot không đồng nghĩa restore process | Resume graph và restore workspace phải được nghiệm thu riêng với process lifecycle |

### 18.1. Đối chiếu với mô hình PC1 / PC2

Trong đường Agent Task được khảo sát, backend trực tiếp gọi `spawn()` và `runWorkspaceCommand()` trên host thực thi backend, hoặc nhờ core issue engine chọn runtime tương ứng. Chưa đủ cơ sở để khẳng định đã có đầy đủ flow **PC2 tự đăng ký Kiro Desktop → khai báo capability → PC1 dispatch node tới PC2** cho module custom này.

Core Paperclip có hệ environment/native/remote runner lớn hơn; khả năng tồn tại trong upstream phải được kiểm tra bằng adapter và deployment cụ thể. Tài liệu không đánh đồng các subsystem đó với một worker registry đã được nối xong cho mọi node trong Workflow Designer.

## 19. Bằng chứng kiểm tra

### 19.1. Cách đọc kết quả

Đọc implementation là bằng chứng về hành vi dự kiến của bản source. Unit test không thay thế chạy provider thật, kiểm tra database, browser acceptance hoặc thử hai máy. Tài liệu này không sửa lỗi ứng dụng trong lúc khảo sát.

| Kiểm tra | Bằng chứng / trạng thái |
| --- | --- |
| Source architecture | Đã đọc API routes, shared schema, graph/runtime/executor, workspace, profile/gateway, RAG và UI liên quan |
| Kiro focused suite | Lần kiểm tra trước trong phiên: 3 file, 7 test đạt; gồm token, adapter identity và refresh-mode selection |
| Frontend source TypeScript | Lần kiểm tra trước đạt khi giới hạn source; broad frontend vướng Storybook generated files/map bị thiếu |
| Backend broad TypeScript | Lần kiểm tra trước thất bại; nhiều lỗi thiếu `Request.actor`; đã sửa lỗi fixture runtime thiếu `taskKey` phát hiện trong test mới |
| Python syntax | `compileall` cho gateway tenant/main/test đã đạt trong lần trước |
| Python gateway tests | Chưa chạy được: host thiếu dependency, cài từ PyPI lỗi DNS |
| Real Kiro/provider | Chưa có bằng chứng end-to-end |
| Two-machine recovery | Chưa có bằng chứng acceptance trên hai máy |
| Agent Task focused suite trong khảo sát này | 38 pass, 1 fail, 8 skip; chi tiết và lượt chẩn đoán ở mục 19.3 |

### 19.2. Lệnh kiểm tra hữu ích

Chạy từ `paperclip/`, dùng binary đã cài để tránh package-manager shim tự tải phiên bản qua mạng:

```powershell
node node_modules/vitest/vitest.mjs run --config backend/vitest.agent-tasks.config.ts
node node_modules/vitest/vitest.mjs run --config backend/vitest.kiro.config.ts
```

Test API/database yêu cầu `PAPERCLIP_TEST_POSTGRES_ADMIN_URL`; test durable checkpoint có điều kiện database tương ứng. Khi không có env, test skip không được ghi nhận như pass về PostgreSQL durability.

Chạy từ `kiro-gateway/` sau khi có Python dependencies:

```powershell
python -m pytest tests/unit/test_paperclip_tenant.py
```

### 19.3. Kết quả khảo sát bổ sung

**Cập nhật launcher cùng ngày:** đã sửa setup probe chỉ dò `dsh` trong PATH bằng resolver dùng chung cho probe/adapter/direct Task. Sau thay đổi, focused Kiro/launcher suite đạt **12 test / 4 file**; gọi DSH source CLI `--help` từ ngoài checkout đạt. Các kết quả 7 test dưới đây là mốc trước cập nhật launcher, không phải tổng mới. Kiểm tra CLI help không thay thế headless execution với provider thật.


Kết quả chạy trực tiếp ngày 08/12/2026:

| Lượt chạy | Kết quả | Diễn giải |
| --- | --- | --- |
| Agent Task focused suite | **38 passed, 1 failed, 8 skipped**; 6 file pass, 1 file fail, 2 file skip | Ca fail: `restores a verified portable Git bundle into a fresh workspace` |
| Kiro focused suite | **7 passed / 3 file** | Token isolation/expiry, profile selection và refresh-mode tests |
| Chạy riêng lại ca restore với TEMP/TMP ngắn hơn | **1 failed, 4 filtered/skipped** trong file workspace test | Qua được lỗi đường dẫn ban đầu nhưng thiếu `result.txt` trong restored worktree |

Lượt đầu restore fail ở `git clone` với thông báo **Filename too long** do đường dẫn temp Windows sandbox dài. Khi chạy riêng với `TEMP`/`TMP` trỏ `C:\Users\ADMIN\AppData\Local\Temp`, ca test vẫn fail ở bước đọc `worktree/result.txt` với **ENOENT**. Vì vậy chưa thể kết luận chỉ là lỗi độ dài đường dẫn; cần điều tra fixture, Git bundle/branch và thao tác restore. Lượt chạy lại chỉ là chẩn đoán test, không sửa implementation và không cung cấp bằng chứng cross-machine recovery.

Các test skip không được tính vào 38 test pass. Không có real-provider call hoặc database acceptance mới được xác nhận trong lần khảo sát này.

Tài liệu đã được kiểm tra các link source tương đối tồn tại và cân bằng code fences. Có **21 sơ đồ Mermaid**; chưa render tự động bằng Mermaid engine trong môi trường này.

## 20. Bản đồ source code

Các đường dưới đây là nguồn chính để truy ngược mô tả. Link tương đối tính từ thư mục gốc repository chứa tài liệu này.

| Chủ đề | Source |
| --- | --- |
| App wiring và auth/API pipeline | [app.ts](paperclip/backend/src/app.ts), [index.ts](paperclip/backend/src/index.ts) |
| Task API và human decisions | [agent-tasks route](paperclip/backend/src/routes/agent-tasks.ts) |
| Workflow API / publish | [workflow-definitions route](paperclip/backend/src/routes/workflow-definitions.ts), [service](paperclip/backend/src/services/workflow-definitions.ts) |
| Task contract/spec | [agent-tasks shared](paperclip/packages/shared/src/agent-tasks.ts), [brief](paperclip/backend/src/services/agent-task-brief.ts) |
| Workflow node/runtime contract | [workflow-definitions shared](paperclip/packages/shared/src/workflow-definitions.ts) |
| Run, snapshot và evidence types | [agent-task-runs shared](paperclip/packages/shared/src/agent-task-runs.ts) |
| LangGraph compilation | [agent-task-graph.ts](paperclip/backend/src/services/agent-task-graph.ts) |
| Lease, checkpoint và step execution | [agent-task-runtime.ts](paperclip/backend/src/services/agent-task-runtime.ts) |
| Provider, direct DSH và core engine bridge | [agent-task-executor.ts](paperclip/backend/src/services/agent-task-executor.ts) |
| Event scheduler | [agent-task-orchestrator.ts](paperclip/backend/src/services/agent-task-orchestrator.ts), [signals](paperclip/backend/src/services/agent-task-signals.ts) |
| Worktree/bundle/artifact | [agent-task-workspace.ts](paperclip/backend/src/services/agent-task-workspace.ts) |
| Transcript/handoff/debate | [agent-task-context.ts](paperclip/backend/src/services/agent-task-context.ts) |
| Core heartbeat dispatch | [heartbeat.ts](paperclip/backend/src/services/heartbeat.ts), [runtime-execution](paperclip/backend/src/services/heartbeat/runtime-execution.ts) |
| DSH adapter và JSON projection | [execute.ts](paperclip/backend/src/adapters/deepseek-harness/execute.ts), [output-projection.ts](paperclip/backend/src/adapters/deepseek-harness/output-projection.ts) |
| Profile UI | [AgentProfileTabs](paperclip/frontend/src/components/AgentProfileTabs.tsx), [KiroConnectionCard](paperclip/frontend/src/components/integrations/KiroConnectionCard.tsx) |
| Kiro profile schema/service/token | [schema](paperclip/packages/db/src/schema/kiro.ts), [service](paperclip/backend/src/services/kiro/service.ts), [token](paperclip/backend/src/services/kiro/token.ts) |
| Kiro credential parsing/encryption/test | [parse](paperclip/backend/src/services/kiro/parse.ts), [crypto](paperclip/backend/src/services/kiro/crypto.ts), [client](paperclip/backend/src/services/kiro/client.ts) |
| Kiro APIs và callback | [kiro route](paperclip/backend/src/routes/kiro.ts), [gateway route](paperclip/backend/src/routes/kiro-gateway.ts) |
| Gateway tenant account resolution | [paperclip_tenant.py](kiro-gateway/kiro/paperclip_tenant.py), [main.py](kiro-gateway/main.py) |
| Gateway API surfaces | [OpenAI routes](kiro-gateway/kiro/routes_openai.py), [Anthropic routes](kiro-gateway/kiro/routes_anthropic.py) |
| DSH CLI/profile boot | [bin.ts](deepseek-harness/apps/cli/src/bin.ts), [profile-boot.ts](deepseek-harness/apps/cli/src/profile-boot.ts) |
| DSH pi-ai provider | [provider.ts](deepseek-harness/packages/llm/llm-pi-ai/src/provider.ts) |
| BMAD catalog | [index.ts](paperclip/packages/bmad-catalog/src/index.ts), [manifest](paperclip/packages/bmad-catalog/generated/bmad.json) |
| Knowledge API và service | [rag route](paperclip/backend/src/routes/rag.ts), [service](paperclip/backend/src/services/rag/service.ts), [client](paperclip/backend/src/services/rag/client.ts) |
| RAG implementation | [ingest](rag-service/src/ingest.ts), [search](rag-service/src/search.ts), [Qdrant](rag-service/src/qdrant.ts), [config](rag-service/src/config.ts) |
| Runtime UI | [TaskDetail](paperclip/frontend/src/pages/TaskDetail.tsx), [ExecutionCenter](paperclip/frontend/src/components/ExecutionCenter.tsx) |
| Hạ tầng local | [Kiro compose](kiro-gateway/docker-compose.yml), [RAG compose](rag-service/docker-compose.yml) |
| Ghi chú subsystem | [execution](paperclip/doc/agent-task-execution.md), [specification](paperclip/doc/agent-task-specification.md), [tenant setup](kiro-gateway/PAPERCLIP_TENANT.md) |

### Bổ sung: portable workflow và agent import

Workflows có import bundle JSON, preview/mapping role, tạo draft trong transaction. Agents có import DSH pack qua API hire chuẩn, xử lý tuần tự và giữ kết quả từng agent khi lỗi; không phải atomic batch. Bộ agent gồm 9 workflow roles và 5 specialist bổ sung, instructions qua managed AGENTS.md; không nhúng credential. File mẫu và hướng dẫn nằm trong `paperclip/frontend/public/workflow-templates/sdlc` và `paperclip/frontend/public/agent-templates/sdlc`. Import không tự execute hoặc bỏ qua hire approval/lifecycle. Adapter DSH đọc configured instructionsFilePath và giữ instructions khi thêm RAG; workflow import chỉ gợi ý agent có imported workflowRole marker khớp và không mơ hồ.

### Phạm vi bảo trì tài liệu

Khi thay đổi graph semantics, identity propagation, runtime dispatch, storage/checkpoint hoặc provider routing, cập nhật flow và giới hạn tương ứng trước khi dùng tài liệu làm cơ sở nghiệm thu. Những nhãn “đã kiểm tra” chỉ áp dụng cho phạm vi, môi trường và thời điểm đã ghi; không tự chuyển sang revision khác.
