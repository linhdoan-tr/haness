# SDLC Agents — DeepSeek Harness

Bộ định nghĩa agent tương ứng các workflow SDLC. Tất cả dùng `deepseek_harness`.

## Import nhanh

1. Vào **Agents → Agent → Import agents**.
2. Chọn `workflow-role-agents.json` để tạo đúng 9 agent khớp role của bộ workflow, hoặc `all-agents.json` để thêm cả PM, PO, SM, UX và DevOps (14 agent).
3. Có thể chọn file JSON riêng. Không chọn pack tổng và file riêng trùng nhau trong cùng lượt.
4. Xem role/capabilities/AGENTS.md, đổi tên hoặc bỏ chọn agent đã tồn tại. Không ghi đè agent cũ.
5. Chọn manager hiện có nếu chính sách tổ chức yêu cầu. Gateway URL/model có thể nhập chung cho lượt import, hoặc dùng cấu hình server.
6. Bấm Import agents và theo dõi kết quả từng agent. Import gọi API hire chuẩn: phân quyền, board approval và kiểm tra setup vẫn áp dụng.
7. Nếu có approval, duyệt trong Inbox và hoàn thành kiểm tra runtime. Có bản ghi agent không đồng nghĩa đã sẵn sàng execute.
8. Sau đó import workflow. Khi có đúng một agent DSH khỏe với marker workflowRole tương ứng, dialog workflow gợi ý binding; bạn vẫn kiểm tra/sửa mapping trước khi import draft.

Import chạy tuần tự qua API hire, **không phải transaction toàn bộ batch**. Nếu agent thứ N lỗi, các agent trước đã tạo vẫn được giữ. Giao diện ghi rõ kết quả, không tạo lại agent đã xác nhận thành công trong cùng dialog. Nếu request lỗi sau khi server đã tạo một phần, kiểm tra danh sách trước khi retry. Đóng/mở lại dialog hoặc refresh sẽ không giữ progress local; danh sách server là nguồn xác nhận.

## Mapping role

| File | Tên | Role workflow | Role lưu trên agent | BMAD |
| --- | --- | --- | --- | --- |
| `01-ba.json` | SDLC BA | BA | `analyst` | Có |
| `02-architect.json` | SDLC Architect | Architect | `architect` | Có |
| `03-dev.json` | SDLC DEV | DEV | `dev` | Có |
| `04-qa.json` | SDLC QA | QA | `qa` | Có |
| `05-reviewer.json` | SDLC Reviewer | Reviewer | `qa` | Có |
| `06-security.json` | SDLC Security | Security | `security` | Hướng dẫn chuyên môn riêng |
| `07-dba.json` | SDLC DBA | DBA | `engineer` | Hướng dẫn chuyên môn riêng |
| `08-investigator.json` | SDLC Investigator | Investigator | `researcher` | Hướng dẫn chuyên môn riêng |
| `09-writer.json` | SDLC Writer | Writer | `general` | Hướng dẫn chuyên môn riêng |
| `10-pm.json` | SDLC PM | PM | `pm` | Có |
| `11-po.json` | SDLC PO | PO | `po` | Có |
| `12-sm.json` | SDLC Scrum Master | SM | `sm` | Có |
| `13-ux.json` | SDLC UX | UX | `ux-expert` | Có |
| `14-devops.json` | SDLC DevOps | DevOps | `devops` | Hướng dẫn chuyên môn riêng |

Reviewer dùng persona QA kèm hướng dẫn review độc lập. Security/DBA/Investigator/Writer/DevOps không bị gán giả thành BMAD role không tồn tại; chuyên môn nằm trong AGENTS.md riêng. Tên agent có thể đổi, workflowRole marker vẫn giữ để gợi ý mapping. BA và PM là hai agent khác nhau; tùy workflow bạn có thể chọn lại người thực hiện.

## Cấu hình và hành vi

- Không chứa company ID, user ID, agent ID, credential Kiro, gateway key, command/cwd tùy ý hoặc secret.
- Model không hardcode trong file; có thể nhập override ở dialog, chỉnh sau trong Harness/Runtime hoặc dùng mặc định DSH.
- Kiro profile lấy từ user chịu trách nhiệm của run, không phải account riêng nhúng vào agent.
- Agent có timer heartbeat tắt và `wakeOnDemand: true`, concurrency tối đa 1/run-agent theo cấu hình được gửi. Các điều kiện setup, governance, budget vẫn thuộc backend.
- Không tự cấp quyền tạo agent, tạo skills hoặc assign task. Quyền cuối cùng theo hệ thống phân quyền/chính sách của Paperclip.
- Instructions được lưu bằng managed `instructionsBundle` với entry `AGENTS.md`, không dùng legacy promptTemplate. DSH adapter đọc instructionsFilePath do runtime cung cấp và đưa nội dung vào prompt, kể cả khi bật RAG.
- Role BMAD được nạp qua adapter DSH khi chạy đúng agent trong core engine. Đường Agent Task DSH trực tiếp không tự trở thành engine dispatch; muốn dùng agent đã bind và instructions của agent cần bật/kiểm tra core engine path phù hợp.
- Thiếu file instructions được cấu hình thì adapter dừng thay vì chạy mất specialization.
- Không execute task, push, publish hoặc deploy khi import. Hướng dẫn agent luôn yêu cầu bằng chứng thực tế và giữ human gates.

## Điều kiện trước khi chạy

- DSH checkout/dependencies hoặc CLI hợp lệ, gateway URL và tenant callback hoạt động.
- User có profile Kiro ở Agent → Profile.
- Hoàn thành hire approval/lifecycle verification nếu có.
- Project có local Git workspace/base commit; Agent Task có graph và durable checkpoint đúng cấu hình.
- Khi agent chưa có manager hợp lệ hoặc org chain báo lỗi, sửa ở trang agent trước khi assign/run.

## Format file

Envelope: `{"format":"paperclip-agents","version":1,"agents":[...]}`.
Mỗi entry có `key`, `name`, `workflowRole`, `role`, `title`, `capabilities`, `instructions`, `adapterType` và `adapterConfig`.
Chỉ cho phép adapter DeepSeek Harness và config model/json/timeoutSec/knowledge đã định nghĩa. UI giới hạn 30 file và tổng 1 MiB; bundle tối đa 30 agents. Chặn key/name trùng và dữ liệu ngoài schema.

## Tái tạo

Từ thư mục `paperclip`:

```powershell
node scripts/generate-sdlc-agents.mjs
node node_modules/vitest/vitest.mjs run --config backend/vitest.workflow-import.config.ts
node node_modules/vitest/vitest.mjs run --config backend/vitest.kiro.config.ts
```

Generator tái tạo JSON; README giữ riêng. Các file đã có schema/contract test, không phải bằng chứng 14 agent đã được hire hoặc chạy provider thật trên instance của bạn. Người dùng chủ động chọn Import để tạo records.
