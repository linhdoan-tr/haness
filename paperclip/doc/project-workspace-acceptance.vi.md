# Đối chiếu nghiệm thu Project Workspace Hub

Nguồn: `project-workspace-handoff.zip`, đặc tả v1.0 ngày 09/12/2026.
Đây là trạng thái triển khai local pilot, **không phải chứng nhận đủ 28 tiêu chí
production**. HTML offline chỉ là tham chiếu UI. Mọi số liệu và ảnh kiểm tra của
bản triển khai lấy từ API acceptance chạy trên database tạm.

“Đã kiểm chứng local” chỉ áp dụng cho phạm vi ghi ở cột cuối. CI, load test,
provider thật, sandbox/credential gateway và phục hồi nhiều máy cần bằng chứng
riêng. Không cộng số test pass thành tỷ lệ hoàn thành sản phẩm.

| AC | Trạng thái | Phạm vi và bằng chứng / phần còn thiếu |
| --- | --- | --- |
| 01 | Một phần | API task/run lọc theo native project privacy trước phân trang; private task/run không lộ cho viewer. Listing project dùng native module. Chưa nghiệm thu mọi subscription/count trong app chính. |
| 02 | Một phần | Registry có access/path selectors. Preview chặn read-only/conditional/subpath khi local runner không thể cưỡng chế. Chưa có sandbox mount/credential riêng theo từng binding. |
| 03 | Đã kiểm chứng local | Task revision/ETag, 428 khi thiếu precondition, 412 khi hai người sửa cùng revision. UI giữ draft; spec schema `version` không bị dùng làm edit revision. |
| 04 | Đã kiểm chứng local | Hai maintainer publish đồng thời: một 201, một 409. Transaction khóa profile; approval gắn đúng hash, revision và base version. |
| 05 | Đã kiểm chứng local | Run giữ context/hash/profile v1 khi v2 được publish. Phiên bản đã publish không bị ghi đè. |
| 06 | Một phần | Auth epoch, deny phiên bản, kiểm lại trước step/publish/download và heartbeat active run. Chưa có SLA thu hồi token/cache/egress ở provider ngoài hoặc containment nhiều máy. |
| 07 | Một phần | Admission cùng key/payload tạo đúng một run; khác payload trả 409. Task lock và request mapping cùng transaction. Chưa chứng minh mọi external adapter chỉ tạo một external run khi timeout. |
| 08 | Một phần | Retry local admission nhận lại run đã tạo. Chưa có external dispatch outbox/inbox và reconcile unknown outcome của mọi adapter. |
| 09 | Một phần | Lease owner fence cho step writes, kể cả callback gửi work về dev. Chưa có monotonic fence xuyên Git/tool gateway và thử kill worker nhiều máy. |
| 10 | Chưa đủ | Scheduler hiện hữu và budget guards được giữ. Chưa có quota org/project/user/agent, fairness/aging theo đặc tả. |
| 11 | Chưa triển khai | Chưa có reservation pool cho shared DB/service/fixture với TTL và fence riêng. |
| 12 | Một phần | Role chỉ chọn context mặc định; restricted resource bị loại và redacted, mandatory thiếu quyền chặn run. Chưa có live ACL gateway ở mỗi tool/retrieval call. |
| 13 | Chưa đủ | Không thực thi script khi khai báo resource; profile không cấp quyền bằng prompt. Local CLI vẫn không phải security sandbox, chưa chứng minh chống bypass policy/đọc secret bằng mã không tin cậy. |
| 14 | Đã kiểm chứng local | Start resolve lại task, nguồn, workflow/subflow và epoch; nguồn hoặc nested workflow đổi làm preview cũ bị từ chối. Preview không cấp credential. |
| 15 | Chưa triển khai đầy đủ | Inline spec/instruction pin vào profile version. Chưa có approved-spec lifecycle độc lập, compiler idempotent và traceability chain. |
| 16 | Đã kiểm chứng local | Policy phân tách tác giả/người duyệt; self-approval bị chặn. Hash khác hoặc draft đổi sau review làm approval không hợp lệ. Chưa có approver groups theo domain ngoài native permissions. |
| 17 | Một phần | Hub run thành công để task ở Needs Review; maintainer khác chấp nhận đúng hash của latest successful evidence mới Done. Chưa có PR/CI/protected-branch freshness thật. |
| 18 | Chưa triển khai đầy đủ | Reuse native activity/run records. Chưa có Hub SSE replay cursor, expired-cursor resync và external sequence reconciliation. |
| 19 | Chưa triển khai | Chưa có onboarding scan sáu bước, provenance đề xuất và xác nhận trước publish. Nhập resource reference không chạy script hoặc tự truy cập URL. |
| 20 | Một phần | HTTP viewer mutation, cross-project read, restricted metadata và artifact live authorization được kiểm tra. Chưa nghiệm thu signed object URLs/WebSocket/Git/knowledge proxy ở môi trường thật. |
| 21 | Đã kiểm chứng local | Rollback tạo draft mới từ version cũ, không đổi published pointer hoặc auth epoch/deny store. Cần review/publish mới. |
| 22 | Chưa đủ | Giữ ownership checks của workspace module hiện hữu. Chưa có cleanup policy/retry/audit hoàn chỉnh cho mọi run-owned runtime và reservation theo đặc tả. |
| 23 | Chưa triển khai | CRDT, presence và two-user document publishing là phần P1 còn lại. |
| 24 | Một phần | Đã render các màn Hub ở desktop/mobile; có loading/empty/error, form labels và native dialog primitives. Chưa nghiệm thu keyboard/screen reader/axe trên toàn app đã đăng nhập. |
| 25 | Đã kiểm chứng local | Capability matrix nói rõ supported/unsupported/unverified; high-risk và mandatory unsupported context không được admission. Chưa hoàn tất compatibility qualification cho production. |
| 26 | Một phần | Required skill thiếu pin/digest hoặc adapter bị chặn; không tự load floating latest. Chưa có verified skill loader/critical-revoke gateway cho active run. |
| 27 | Chưa triển khai | Jira/Git canonical field conflict inbox và loop prevention còn thuộc P1 integration. |
| 28 | Chưa nghiệm thu | Test dùng DB tạm và source/artifact fingerprints. Chưa có disaster-recovery rehearsal DB/object store/external mappings và reconciliation sau restore. |

## Các bộ kiểm tra

- Hub: `pnpm exec vitest run --config backend/vitest.workspace-hub.config.ts`.
- Agent Tasks: `pnpm exec vitest run --config backend/vitest.agent-tasks.config.ts`.
- Các test HTTP cần `PAPERCLIP_TEST_POSTGRES_ADMIN_URL`; tạo/xóa database tạm,
  không bỏ authentication của ứng dụng đang chạy.
- `PAPERCLIP_HUB_EVIDENCE_DIR` lưu response thật để kiểm tra render.
- `pnpm verify` có thể yêu cầu broader CI (exit 2); không thay bằng tuyên bố đã
  pass CI. Mọi bằng chứng cần chạy lại khi input liên quan thay đổi.

## Thứ tự tiếp theo

Chốt runtime sandbox và credential/knowledge gateway thực tế trước khi mở
production. Sau đó triển khai quota/reservation và external dispatch/reconcile,
Git/CI evidence, revocation/containment và recovery acceptance. Spec Compiler,
Jira sync, traceability và CRDT tiếp tục theo các phase trong handoff. Không gắn
nhãn các mục này là hoạt động thật chỉ vì đã có mục tương ứng trên UI.
