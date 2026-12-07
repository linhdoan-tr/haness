# Chạy DeepSeek Harness (dsh) làm agent runtime cho Paperclip

Thư mục này chứa **launcher + overlay** để adapter `deepseek_harness` của Paperclip
gọi được DeepSeek Harness (`dsh`) chạy **từ source**, không cần cài global hay build.

| File | Vai trò |
| --- | --- |
| `dsh.cmd` | Launcher cho **Windows** (Paperclip gọi file này thay cho lệnh `dsh`). |
| `dsh.sh` | Launcher cho **Linux/macOS** (tương đương). |
| `kiro-gateway.patch.yml` | Overlay dsh: định tuyến model qua kiro-gateway + preset quyền sandbox. Không chứa đường dẫn máy, đọc config từ env. |

## Giả định bố cục repo (quan trọng cho tính di động)

Launcher tự tìm repo dsh **tương đối với chính nó**, nên 2 thứ phải là "anh em"
dưới cùng một thư mục gốc:

```
<root>/
├─ paperclip/                 # repo này
│  └─ integrations/dsh/       # thư mục này (dsh.cmd, dsh.sh, overlay)
└─ deepseek-harness/          # repo dsh (có node_modules sau khi pnpm install)
```

Nếu bố cục khác, đặt biến môi trường `DSH_REPO` trỏ tới repo dsh (xem dưới).

## Yêu cầu trên mỗi máy

1. **Node** đủ phiên bản cho dsh: `^24.22.3 || >=26.13.1`.
2. **Repo dsh đã `pnpm install`** (launcher chạy từ source qua `tsx`; cần `node_modules`).
   Trên Windows path dài, xem `deepseek-harness/.npmrc` (virtual-store-dir ngắn) đã cấu hình sẵn.
3. **kiro-gateway** chạy và cấp credential Kiro hợp lệ (mặc định dự án: `192.168.0.105:8000`).

## Cấu hình agent trong Paperclip

Ở trang **Agent → Harness / Runtime → Advanced**:

- **dsh command** = đường dẫn tuyệt đối tới launcher trên máy đó, ví dụ:
  - Windows: `C:\...\paperclip\integrations\dsh\dsh.cmd`
  - Linux/mac: `/.../paperclip/integrations/dsh/dsh.sh`
  (Hoặc đặt file này lên PATH với tên `dsh` rồi để command = `dsh`.)
- **Model**: chọn từ danh sách gateway (vd `claude-sonnet-4.6`).
- **Prompt template**: `{{context.paperclipIssue.description}}` (đưa thẳng task để agent
  hành động) hoặc `{{context.paperclipTaskMarkdown}}` (giàu ngữ cảnh hơn).

## Biến môi trường

Gateway (adapter/Paperclip truyền vào — đặt ở `paperclip/.env` hoặc env của agent):

| Biến | Ý nghĩa |
| --- | --- |
| `PAPERCLIP_DSH_GATEWAY_URL` | Base URL OpenAI-compat của kiro-gateway, vd `http://192.168.0.105:8000/v1`. |
| `PAPERCLIP_DSH_GATEWAY_API_KEY` | Key gateway (PROXY_API_KEY). Adapter cũng đẩy sang dsh qua `KIRO_GATEWAY_API_KEY`. |

Override đường dẫn của launcher (chỉ đặt khi cần, trong env của agent hoặc shell):

| Biến | Ý nghĩa |
| --- | --- |
| `DSH_REPO` | Đường dẫn tuyệt đối tới repo `deepseek-harness` nếu không phải sibling. |
| `DSH_NODE` | Đường dẫn `node`/`node.exe` nếu `node` không resolve được trong env spawn tối giản. |

## Vì sao launcher cần tồn tại (tóm tắt)

- `dsh` không được cài global và bản build sẵn không resolve workspace packages →
  chạy từ source qua `tsx` + `TSX_TSCONFIG_PATH` (để `@deepseek-ai/cordis`… trỏ về source).
- Paperclip có thể spawn adapter với **env tối giản (không PATH)** → launcher tự thêm PATH
  và có thể gọi node bằng đường dẫn tuyệt đối (`DSH_NODE`).
- Overlay `--patch` định tuyến model qua kiro-gateway và đặt preset quyền
  **autonomous-workspace** (tự chủ nhưng ghi bị giới hạn trong workspace của run = sandbox).

## Còn dang dở

Xem `paperclip/doc/plans/2026-12-05-deepseek-harness-task-lifecycle.md`: agent làm xong
việc nhưng chưa "báo kết quả + đóng task" gọn gàng (lượt-2 rỗng ở tầng dsh↔gateway;
và cần nối Paperclip MCP task-tools vào profile dsh).
