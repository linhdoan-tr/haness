# Build & Run Paperclip trên Windows

Hướng dẫn build và chạy **Paperclip web admin** (UI `@paperclipai/ui` do `@paperclipai/server`
phục vụ tại `http://localhost:3100`) trên máy Windows này.

Tất cả thao tác gói trong một script: [`build-web-admin-windows.ps1`](build-web-admin-windows.ps1).
Script đã bake sẵn mọi workaround Windows cần thiết (xem phần [Workaround](#workaround-đã-áp-dụng)).

---

## TL;DR

```powershell
# Lần đầu: check môi trường + cài deps + build UI (ra ui/dist)
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1

# Chạy app (dev stack: server + UI) tại http://localhost:3100
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1 -Stage run -SkipInstall
```

Mở trình duyệt: **http://localhost:3100** (onboarding: `http://localhost:3100/onboarding`).

> Chạy script từ thư mục gốc repo. Đường dẫn ở trên là tương đối tới `paperclip/`.
>
> **Lưu ý cách gọi:** máy này dùng Windows PowerShell 5.1 (không có `pwsh`), và
> script `.ps1` bị chặn bởi ExecutionPolicy — nên phải gọi bằng
> `powershell -ExecutionPolicy Bypass -File ...` như trên. Máy cũng **không có
> `pnpm` trên PATH** (chỉ có Corepack); stage `run` tự tạo wrapper `pnpm` tạm
> trong `.paperclip/pnpm-bin/` và chạy dev stack qua Git Bash, nên không cần cài
> pnpm thủ công.
>
> **Log khi crash:** stage `run` ghi toàn bộ output ra
> **`paperclip/.paperclip/dev-run.log`** (qua `tee` — vừa hiện màn hình vừa lưu
> file). dev-runner spawn server + UI với `stdio:"inherit"` nên output của chúng
> cũng vào chung log này. Nếu cửa sổ Git Bash con bật lên rồi đóng/crash
> ("Session ended") chưa kịp đọc, mở file log đó để biết nguyên nhân. Các cửa sổ
> Git Bash thoáng qua là do `.npmrc script-shell=bash` chạy từng script pnpm —
> bình thường.

---

## Yêu cầu trước khi chạy

| Thành phần | Ghi chú |
| --- | --- |
| **Node 24** | repo ghim `.nvmrc = 24`. Node khác major vẫn có thể chạy nhưng nên dùng 24. |
| **pnpm** | Lấy từ PATH, nếu không có thì dùng Corepack shim. Máy này có shim tại `C:\Users\ADMIN\AppData\Local\pnpm-shim` (thêm vào PATH). |
| **Git for Windows (Git Bash)** | Các bước build POSIX (`mkdir -p`, `cp`, `&&`) chạy qua `C:/Program Files/Git/bin/bash.exe` (khai báo trong `.npmrc` `script-shell`). |
| **Docker Postgres** | DB ngoài trên cổng **5433** (container `paperclip-postgres`, `postgres:16-alpine`). Chỉ cần cho **stage run**, không cần cho build. Khởi động: `docker start paperclip-postgres`. |

> **Tự load `.env`:** script luôn đọc `paperclip/.env` **trước tiên** và nạp **toàn
> bộ** `KEY=value` vào môi trường (biến nào đã có sẵn trong môi trường thì giữ
> nguyên, không ghi đè); biến nào `.env` không có mới dùng default. Nhờ vậy
> `DATABASE_URL`, `PORT`, `PAPERCLIP_RUNNER_BINARY`, `COREPACK_NPM_REGISTRY`,
> `RAG_SERVICE_*`, … trong `.env` được áp cho cả build lẫn backend con. Stage
> `check` in ra các key đã nạp (chỉ tên key, không in giá trị).

Chạy riêng bước kiểm tra môi trường:

```powershell
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1 -Stage check
```

---

## Các stage

Script điều khiển bằng `-Stage`:

| Stage | Làm gì |
| --- | --- |
| `check` | Chỉ kiểm tra prerequisite + môi trường Windows. |
| `install` | `pnpm install` + pre-build `@paperclipai/plugin-sdk`. |
| `web` | `vite build` UI → `ui/dist` (bản production của web admin). |
| `server` | Build `@paperclipai/server` (tùy chọn; có thể cần Rust runner). |
| `run` | Khởi động web admin (mặc định dev stack) tại `-Port`. |
| `all` *(mặc định)* | `check → install → web`. |

Cờ bổ sung:

- `-Run` — build xong tự chạy luôn (tương đương nối thêm stage run).
- `-RunMode <dev|ui-only|preview>` — kiểu chạy (mặc định `dev`).
  - `dev`: full stack (server + UI) qua `pnpm dev`. Đây là cách phục vụ `http://localhost:3100/onboarding`.
  - `ui-only`: chỉ Vite UI dev server (`pnpm dev:ui`), không backend.
  - `preview`: serve `ui/dist` đã build bằng `vite preview` (phải chạy stage `web` trước).
- `-Port <n>` — cổng dev stack. Thứ tự ưu tiên: `-Port` → `PORT` trong `.env` → `3100`.
- `-DatabaseUrl <conn>` — Postgres ngoài. Thứ tự: `-DatabaseUrl` → `DATABASE_URL` trong `.env` → `postgres://paperclip:paperclip@localhost:5433/paperclip`.
- `-RunnerBinary <path>` — đường dẫn `paperclip-runnerd`. Thứ tự: `-RunnerBinary` → `PAPERCLIP_RUNNER_BINARY` trong `.env` → placeholder `C:\pv\paperclip-runnerd.placeholder.exe` (tạo rỗng nếu chưa có).
- `-CorepackNpmRegistry <url>` — registry để Corepack tải pnpm đã ghim. Script **export `COREPACK_NPM_REGISTRY` trước mọi lệnh pnpm/corepack** nên máy mới (hoặc sau proxy/mirror) tải được pnpm (sửa lỗi `corepack ECONNRESET`). Thứ tự: `-CorepackNpmRegistry` → `COREPACK_NPM_REGISTRY` trong `.env` → `https://registry.npmjs.org`.
- `-RagServiceUrl <url>` / `-RagServiceSecret <secret>` — RAG "Second Brain" service. **Đọc theo thứ tự ưu tiên: cờ truyền vào → biến môi trường `RAG_SERVICE_URL`/`RAG_SERVICE_SECRET` đang có → default dev** (`http://127.0.0.1:8900` / `change-me`). Nên nếu bạn `export`/`$env:` sẵn 2 biến này trước khi chạy, script lấy từ đó thay vì ép default. `RAG_SERVICE_SECRET` **phải khớp** secret của chính rag-service, nếu không HMAC token sẽ sai.
- `-NoFrozenLockfile` — `pnpm install` không `--frozen-lockfile` (cho phép cập nhật lockfile).
- `-SkipInstall` — bỏ qua stage install (khi `node_modules` đã sẵn sàng).

---

## Quy trình thường dùng

**1. Build lần đầu (fresh checkout):**

```powershell
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1
```

**2. Chạy app:**

```powershell
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1 -Stage run -SkipInstall
```

**3. Build xong chạy luôn trong một lệnh:**

```powershell
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1 -Run
```

**4. Chỉ build lại bundle UI (không cài lại deps):**

```powershell
powershell -ExecutionPolicy Bypass -File paperclip/doc/me/run/build-web-admin-windows.ps1 -Stage web -SkipInstall
```

Dừng server: `Ctrl+C` trong cửa sổ đang chạy.

---

## Cổng đã bị chiếm (EADDRINUSE)

Nếu đã có một dev stack chạy nền giữ cổng 3100, chạy stage `run` lần nữa sẽ lỗi `EADDRINUSE`.
Tìm và tắt tiến trình đang giữ cổng rồi chạy lại:

```powershell
netstat -ano | Select-String ":3100\s" 
Stop-Process -Id <PID> -Force
```

Hoặc cứ dùng cái đang chạy: mở thẳng http://localhost:3100.

---

## Giới hạn hiện tại

1. **Agent task execution chưa hoạt động.** Script dùng **runner Rust placeholder** (binary rỗng) để dev
   boot được. Build / UI / DB / đăng nhập chạy bình thường, nhưng chạy agent thật cần build
   `paperclip-runnerd` (cài Rust qua `rustup`, mức user, không cần admin) hoặc cung cấp binary có sẵn,
   rồi trỏ `-RunnerBinary` tới nó.
2. **Agent JWT missing.** Log khởi động nhắc `npx paperclipai onboard`. Chỉ cần nếu dùng luồng agent CLI;
   xem/thao tác UI thì không bắt buộc.
3. **Embedded Postgres bị bỏ qua.** Dùng Postgres Docker ngoài (:5433) vì bản nhúng thiếu
   `vcruntime140_1.dll` (chưa cài VC++ 2015–2022 x64 redist). Muốn dùng PG nhúng thì cài redistributable đó.

---

## Workaround đã áp dụng

Các workaround này được script xử lý tự động hoặc đã vá sẵn trong checkout:

- **pnpm shim**: pnpm không trên PATH → dùng Corepack shim (`C:\Users\ADMIN\AppData\Local\pnpm-shim`).
  Script tự resolve pnpm từ PATH, nếu không có thì fallback Corepack.
- **Long paths**: base dir quá dài → `ENAMETOOLONG` với deps đã patch. Vá qua `.npmrc`:
  `virtual-store-dir=C:\pv` + `virtual-store-dir-max-length=60`; thêm `git config core.longpaths true`.
- **POSIX build scripts**: các package dùng `mkdir -p`/`cp`/`&&` → fail dưới cmd. Vá qua `.npmrc`:
  `script-shell=C:/Program Files/Git/bin/bash.exe`.
- **CRLF**: clone bị `core.autocrlf=true` → file `.sql` migration thành CRLF, hỏng sha256 →
  lỗi assertion migration. Vá: `git config core.autocrlf false; git config core.eol lf; git reset --hard HEAD`.
- **Symlink EPERM**: `scripts/link-plugin-dev-sdk.mjs` postinstall tạo symlink (cần Dev Mode/admin).
  Đã patch local để fallback sang **junction** khi gặp EPERM/EACCES.
- **plugin-sdk pre-build**: dev-runner build runner trước plugin-sdk nên fresh clone hit
  `ERR_MODULE_NOT_FOUND` trên `plugin-sdk/dist`. Script pre-build `@paperclipai/plugin-sdk` trong stage install.
- **Rust runner bypass**: `PAPERCLIP_RUNNER_BINARY` trỏ placeholder để dev boot mà không cần cargo.

Tham khảo chi tiết trong phần header của [`build-web-admin-windows.ps1`](build-web-admin-windows.ps1).
