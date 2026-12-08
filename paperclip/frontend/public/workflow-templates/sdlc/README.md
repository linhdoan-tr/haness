# Bộ workflow SDLC — Import vào Paperclip

Ngày tạo: 08/12/2026. Định dạng: `paperclip-workflows`, version `1`.

## Cách dùng nhanh

1. Reload Paperclip; vào **Workflows → Import workflows**.
2. Chọn `all-workflows.json` để xem trước cả 12 workflow, hoặc chọn một/nhiều file JSON riêng. Không chọn đồng thời pack tổng và file riêng trùng nhau.
3. Chọn workflow cần tạo; sửa tên nếu đã tồn tại trong tổ chức. File không ghi đè workflow cũ.
4. Gán agent hiện có cho từng role nếu muốn. Có thể để trống để cấu hình sau trong Designer.
5. Bấm **Import drafts**. Toàn bộ lựa chọn được lưu trong một transaction; nếu lỗi thì không tạo dở một phần.
6. Mở từng draft trong Designer, kiểm tra node/command/agent/model, rồi publish theo quy trình của tổ chức.
7. Tạo task thuộc project, chọn đúng task type và workflow. Điền specification, input, tiêu chí nghiệm thu và các điều kiện chạy; sau đó bắt đầu run.

Import chỉ tạo bản nháp; không chạy command, gọi scanner, tạo project record, publish hoặc deploy.

## Điều kiện trước khi execute

- Đã có company, user và profile Kiro hợp lệ; gateway tenant mode hoạt động.
- Đã cấu hình DSH và durable PostgreSQL checkpoint cho Agent Tasks.
- Đã tạo Project trong Paperclip, gắn local Git repository có initial commit, chọn branch/base ref hợp lệ.
- Workflow **New Project** tạo ứng dụng trong repository đã được cấu hình (có thể repo rỗng sau initial commit). Nó không tự gọi API tạo Project hoặc provision cloud.
- Các công cụ thực tế cần có trên execution host: ví dụ Node, Java/Maven/Gradle, .NET, Python, scanner hoặc load generator tùy dự án. Không giả định công cụ đã được cài.
- Security/load/migration chỉ dùng repository và môi trường test đã được phê duyệt; không dùng dữ liệu hoặc endpoint production mặc định.

## Agent và BMAD

| Role trong workflow | Agent gợi ý | BMAD role lưu trên agent |
| --- | --- | --- |
| BA | Business Analyst hoặc PM phù hợp scope | `analyst` hoặc `pm` |
| Architect | Technical Architect | `architect` |
| DEV | Software Developer | `dev` |
| QA | Test Architect/QA | `qa` |
| Reviewer | Reviewer có hướng dẫn độc lập | `qa`, `architect` hoặc role phù hợp |
| Security | Security reviewer có kiến thức dự án | Không có BMAD Security riêng; chọn persona phù hợp và bổ sung hướng dẫn |
| DBA | Database engineer | Không có BMAD DBA riêng; chọn agent phù hợp và bổ sung hướng dẫn |
| Investigator | Incident/RCA analyst | `analyst`, `dev` hoặc agent chuyên biệt |
| Writer | Technical writer | Chọn agent có hướng dẫn tài liệu phù hợp |

Gán agent theo role là một mapping trong company khi import; không suy diễn role từ tên agent. Khi bật core-engine path, BMAD được nạp bởi adapter DSH theo role thật của agent được bind. Đường DSH trực tiếp hiện sử dụng persona theo node; không khẳng định mọi node đều nạp BMAD bundle đầy đủ. Nhiều role có thể dùng cùng một agent nếu phù hợp, nhưng vẫn là các step tách biệt.

## Specification cần điền

| Nhóm | Input tối thiểu |
| --- | --- |
| Mọi task | Objective, in/out-of-scope, acceptance criteria, repository/base branch, constraint stack, output yêu cầu, cách kiểm chứng |
| New project | Người dùng/mục tiêu, MVP, stack được duyệt, NFR, ADR và điều kiện khởi động |
| Feature/API | User stories, contract, compatibility, permission rules, sandbox integration |
| Bug/hotfix | Reproduction, expected/actual, version, logs, impact, phạm vi patch |
| Testing | Requirement matrix, target test environment, fixtures, coverage/exit criteria |
| Security | Phạm vi được phép, công cụ, assets/targets, severity/exit policy, residual risk |
| Performance | Workload, dataset, concurrency/rate/duration, warmup, SLO số cụ thể p95/p99, throughput, error/resource limits và stop conditions |
| Migration | Disposable database, dataset, upgrade/rollback/reconciliation, lock/performance limits |
| CI/CD/release | CI provider, local build/package commands, artifact/version rules, required approvals và rollback |

## Kiểm chứng bằng lệnh thật

Mỗi workflow có step DEV tạo `.paperclip-workflow/<workflow-key>-verify.mjs`. Đây là wrapper Node gọi **lệnh thực tế của repository**, ghi stdout/stderr, exit codes, tool versions và evidence. Tên script là đường dẫn cố định để command node gọi được trên Windows; nội dung script do agent triển khai theo stack và specification đã duyệt.

- Thiếu command/tool/target/threshold bắt buộc phải hỏi lại hoặc fail; không tạo script chỉ `exit 0`.
- Có approval để người dùng đọc implementation/runner trước khi command node thực thi; command node cũng giữ approval gate của runtime.
- Chỉ khi lệnh thực tế đạt và node verification có đủ evidence thì graph mới đi tới human acceptance cuối.
- Verdict của model khác với kết quả test. Model không được tự suy diễn scan/load test đã chạy.
- Scripts chưa tồn tại trước bước chuẩn bị; nếu chạy thiếu bước hoặc agent không tạo script thì command fail, không báo thành công giả.
- Workflow không tự retry side effect; `retries: 0`. Khi verification fail, sửa task và tạo run mới. Không có vòng tự sửa vô hạn.
- Không auto-push, publish, deploy hoặc apply production migration. Release tạo package/checklist/handover cục bộ cho operator.

## Danh mục

| File | Workflow | Task type | Nodes |
| --- | --- | --- | --- |
| `01-new-project.json` | SDLC · New Project | Environment Setup | 14 |
| `02-feature-development.json` | SDLC · Feature Development | Feature Development | 13 |
| `03-bug-fix.json` | SDLC · Bug Fix | Bug Fix | 13 |
| `04-testing.json` | SDLC · Test Strategy and Execution | Test Execution | 12 |
| `05-security.json` | SDLC · Security Assessment and Remediation | Security Review | 13 |
| `06-performance.json` | SDLC · Performance Baseline and Optimization | Performance Testing | 13 |
| `07-hotfix.json` | SDLC · Controlled Hotfix | Hotfix | 12 |
| `08-api-integration.json` | SDLC · API and Integration Delivery | API Development | 13 |
| `09-database-migration.json` | SDLC · Database Change and Migration | Database Migration | 13 |
| `10-refactoring.json` | SDLC · Refactoring and Technical Debt | Refactoring | 13 |
| `11-cicd.json` | SDLC · CI/CD Pipeline Engineering | CI/CD | 12 |
| `12-release.json` | SDLC · Release Readiness and Handover | Release | 12 |

## Flow của từng workflow

Thứ tự dưới đây được lấy trực tiếp từ file JSON. Gate chấp thuận và command gate đều cần human xử lý. Mỗi role step có instructions, đầu ra yêu cầu, timeout và runtime cụ thể trong JSON.

### SDLC · New Project

Create an application in an existing configured empty Git workspace; discovery, PRD, architecture, scaffolding, tests and handover.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | BA | Discovery and PRD |
| 3 | `agent` | Architect | Architecture and implementation plan |
| 4 | `approval` | — | Approve scope, architecture and stack |
| 5 | `agent` | DEV | Scaffold application and implement MVP |
| 6 | `agent` | QA | Build acceptance and smoke suite |
| 7 | `agent` | Security | Baseline security review |
| 8 | `agent` | DEV | Prepare fail-closed verification runner |
| 9 | `approval` | — | Review implementation and verification runner before execution |
| 10 | `command` | — | Execute real verification and collect evidence |
| 11 | `verification` | QA | Independent acceptance and evidence verdict |
| 12 | `agent` | Writer | Handover and residual risks |
| 13 | `approval` | — | Human acceptance and delivery decision |
| 14 | `end` | — | Done |

### SDLC · Feature Development

Deliver a feature with requirements, design, implementation, automated verification, parallel review and acceptance.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | BA | Requirements and acceptance criteria |
| 3 | `agent` | Architect | Impact and technical design |
| 4 | `approval` | — | Approve feature scope and design |
| 5 | `agent` | DEV | Implement feature and tests |
| 6 | `agent` | QA | Extend acceptance and regression coverage |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · Bug Fix

Reproduce the defect, prove a failing regression, identify root cause, fix minimally and verify surrounding behavior.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | Investigator | Reproduce and root cause analysis |
| 3 | `agent` | QA | Create failing regression |
| 4 | `approval` | — | Approve diagnosis and fix scope |
| 5 | `agent` | DEV | Implement targeted fix |
| 6 | `agent` | Reviewer | Review fix and regression strength |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · Test Strategy and Execution

Build and execute a risk-based test plan with traceability, fixtures, automation and a defect report.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | QA | Test strategy and requirement traceability |
| 3 | `approval` | — | Approve test environment and scope |
| 4 | `agent` | QA | Implement reproducible automated suite |
| 5 | `agent` | Reviewer | Review test quality |
| 6 | `agent` | DEV | Prepare fail-closed verification runner |
| 7 | `approval` | — | Review implementation and verification runner before execution |
| 8 | `command` | — | Execute real verification and collect evidence |
| 9 | `verification` | QA | Independent acceptance and evidence verdict |
| 10 | `agent` | Writer | Handover and residual risks |
| 11 | `approval` | — | Human acceptance and delivery decision |
| 12 | `end` | — | Done |

### SDLC · Security Assessment and Remediation

Threat model, authorized local static/dependency checks, prioritized findings, remediation and retest.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | Security | Scope and threat model |
| 3 | `approval` | — | Approve security scope and scan targets |
| 4 | `agent` | Security | Static and dependency assessment |
| 5 | `agent` | DEV | Remediate confirmed findings |
| 6 | `agent` | QA | Security retest and regression automation |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · Performance Baseline and Optimization

Define workload/SLOs, capture a reproducible baseline, profile bottlenecks, optimize and compare under identical conditions.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | Architect | Workload and performance acceptance |
| 3 | `approval` | — | Approve isolated load-test target and limits |
| 4 | `agent` | QA | Baseline workload and measurements |
| 5 | `agent` | Investigator | Profile and identify bottlenecks |
| 6 | `agent` | DEV | Implement targeted optimization |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · Controlled Hotfix

Containment proposal, minimal patch, critical regressions and an operator-approved release handover.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | Investigator | Incident diagnosis and containment plan |
| 3 | `approval` | — | Approve hotfix scope and rollback plan |
| 4 | `agent` | DEV | Implement minimal hotfix |
| 5 | `agent` | QA | Critical path and targeted regression tests |
| 6 | `agent` | DEV | Prepare fail-closed verification runner |
| 7 | `approval` | — | Review implementation and verification runner before execution |
| 8 | `command` | — | Execute real verification and collect evidence |
| 9 | `verification` | QA | Independent acceptance and evidence verdict |
| 10 | `agent` | Writer | Handover and residual risks |
| 11 | `approval` | — | Human acceptance and delivery decision |
| 12 | `end` | — | Done |

### SDLC · API and Integration Delivery

Define API contracts, implement provider/client behavior and verify compatibility, failures and idempotency.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | BA | Integration requirements |
| 3 | `agent` | Architect | Contract and resilience design |
| 4 | `approval` | — | Approve API contract and test endpoints |
| 5 | `agent` | DEV | Implement API or integration |
| 6 | `agent` | QA | Contract and failure scenario suite |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · Database Change and Migration

Analyze schema/data impact, design reversible migrations and verify on disposable databases with realistic data.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | DBA | Schema impact and migration plan |
| 3 | `approval` | — | Approve migration plan and disposable test database |
| 4 | `agent` | DEV | Implement migration and application compatibility |
| 5 | `agent` | QA | Migration and rollback test suite |
| 6 | `agent` | DBA | Review migration evidence and rollout readiness |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · Refactoring and Technical Debt

Characterize behavior, define a bounded design change, refactor with compatibility checks and review maintainability.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | Architect | Refactoring scope and invariants |
| 3 | `agent` | QA | Characterization tests |
| 4 | `approval` | — | Approve refactoring boundaries |
| 5 | `agent` | DEV | Refactor in bounded steps |
| 6 | `agent` | Reviewer | Maintainability and compatibility review |
| 7 | `agent` | DEV | Prepare fail-closed verification runner |
| 8 | `approval` | — | Review implementation and verification runner before execution |
| 9 | `command` | — | Execute real verification and collect evidence |
| 10 | `verification` | QA | Independent acceptance and evidence verdict |
| 11 | `agent` | Writer | Handover and residual risks |
| 12 | `approval` | — | Human acceptance and delivery decision |
| 13 | `end` | — | Done |

### SDLC · CI/CD Pipeline Engineering

Design and validate build/test/package pipelines, permissions, artifact handling and recovery without automatic deployment.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | Architect | Pipeline requirements and trust model |
| 3 | `approval` | — | Approve CI permissions and publishing boundaries |
| 4 | `agent` | DEV | Implement pipeline configuration |
| 5 | `agent` | QA | Validate pipeline syntax and local commands |
| 6 | `agent` | DEV | Prepare fail-closed verification runner |
| 7 | `approval` | — | Review implementation and verification runner before execution |
| 8 | `command` | — | Execute real verification and collect evidence |
| 9 | `verification` | QA | Independent acceptance and evidence verdict |
| 10 | `agent` | Writer | Handover and residual risks |
| 11 | `approval` | — | Human acceptance and delivery decision |
| 12 | `end` | — | Done |

### SDLC · Release Readiness and Handover

Validate acceptance, package locally, review security/migration evidence and produce release/rollback handover for operators.

| Bước | Loại | Role | Công việc |
| --- | --- | --- | --- |
| 1 | `start` | — | Start |
| 2 | `agent` | BA | Release scope and acceptance matrix |
| 3 | `agent` | QA | Release regression and packaging preparation |
| 4 | `agent` | Security | Residual risk and configuration review |
| 5 | `agent` | Writer | Release notes and rollback runbook |
| 6 | `agent` | DEV | Prepare fail-closed verification runner |
| 7 | `approval` | — | Review implementation and verification runner before execution |
| 8 | `command` | — | Execute real verification and collect evidence |
| 9 | `verification` | QA | Independent acceptance and evidence verdict |
| 10 | `agent` | Writer | Handover and residual risks |
| 11 | `approval` | — | Human acceptance and delivery decision |
| 12 | `end` | — | Done |

## Format file và giới hạn import

```json
{
  "format": "paperclip-workflows",
  "version": 1,
  "workflows": [
    {
      "key": "company-feature",
      "name": "Company feature delivery",
      "taskType": "Feature Development",
      "description": "...",
      "graph": { "nodes": [], "edges": [] }
    }
  ]
}
```

Ví dụ trên minh họa envelope, không phải graph chạy được. Dùng các file kèm theo để có graph đầy đủ.

- UI nhận tối đa 30 file JSON, tổng kích thước 1 MiB; bundle tối đa 30 workflows.
- Chặn key/name trùng, node/edge ID trùng, cạnh tham chiếu sai, cycle, node không đi được từ Start tới End, thiếu command hoặc role cần thiết.
- Portable graph yêu cầu đúng một Start/End. Subflow phải được expand trước khi import.
- Không cho nhúng `agentId` khác company hoặc companyId vào file; chọn agent ở bước mapping. Không import credential.
- Runtime import chấp nhận `DeepSeek Harness` và `Direct DeepSeek`, hoặc trống để dùng mặc định; label Kiro/Codex/Claude trong catalog không tự biến thành runtime đã hỗ trợ.
- Mẫu hiện tại dùng DAG tuyến tính có gate rõ ràng để dễ kiểm tra; import vẫn kiểm tra các node type/condition/join được hỗ trợ trong graph contract.
- Các file là định nghĩa đã được schema/test kiểm tra, không phải bằng chứng toàn bộ 12 workflow đã chạy end-to-end với Kiro/công cụ thật.

## Tái tạo bộ file

Từ thư mục `paperclip`:

```powershell
node scripts/generate-sdlc-workflows.mjs
node node_modules/vitest/vitest.mjs run --config backend/vitest.workflow-import.config.ts
```

Hướng dẫn này là tài liệu vận hành đi cùng các file; generator tái tạo JSON, không sửa README.
