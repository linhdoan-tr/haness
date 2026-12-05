# Nhiều task cùng một repo — mô hình đồng thời

> Tài liệu để kiểm chứng cách Paperclip xử lý **khác task nhưng cùng repo** khi nhiều
> người/agent làm song song trên một project. Các khẳng định dưới đây đối chiếu với mã
> nguồn (xem mục "Nguồn trong mã" ở cuối).

## 1. Ý tưởng cốt lõi

Ranh giới công việc nằm ở **cấp task**, không phải cấp repo:

- Mỗi task có **đúng một assignee** (người *hoặc* agent) — mô hình single-assignee.
- Mỗi task khi chạy được cấp **một execution workspace riêng** = một checkout riêng của repo.
- Mỗi workspace làm trên **branch riêng**, tách từ cùng một base ref (vd `master`).
- Va chạm **không** xảy ra lúc chạy; chỉ xuất hiện khi **gộp branch** → giải quyết ở tầng PR.

## 2. Sơ đồ: một repo → nhiều workspace/branch → PR → merge

```mermaid
flowchart TD
    subgraph PRJ["Project (1 ngân sách chung · activity log)"]
        T1["Task A<br/>assignee: Agent 1"]
        T2["Task B<br/>assignee: Agent 2"]
        T3["Task C<br/>assignee: Người"]
    end

    REPO["Repo chung<br/>base ref: master"]

    subgraph ISO["Execution workspaces (cô lập)"]
        W1["Workspace A<br/>checkout riêng<br/>branch: feat/task-A"]
        W2["Workspace B<br/>checkout riêng<br/>branch: feat/task-B"]
        W3["Workspace C<br/>checkout riêng<br/>branch: feat/task-C"]
    end

    PR["PR / branch delivery<br/>(GitHub · GitLab)"]
    MASTER["master sau merge"]

    T1 --> W1
    T2 --> W2
    T3 --> W3

    REPO -. "clone + tạo branch từ base" .-> W1
    REPO -. "clone + tạo branch từ base" .-> W2
    REPO -. "clone + tạo branch từ base" .-> W3

    W1 --> PR
    W2 --> PR
    W3 --> PR

    PR -->|review + resolve conflict| MASTER

    classDef repo fill:#1e3a5f,stroke:#4a90d9,color:#fff;
    classDef ws fill:#2d4a2d,stroke:#5cb85c,color:#fff;
    classDef pr fill:#5f4a1e,stroke:#d9a84a,color:#fff;
    class REPO,MASTER repo;
    class W1,W2,W3 ws;
    class PR pr;
```

**Đọc sơ đồ:** 3 task khác nhau cùng một repo → mỗi task một workspace + branch riêng,
chạy song song không đụng file của nhau → mỗi branch deliver thành PR → người review và
merge lần lượt về `master`; conflict (nếu có) xử lý tại PR.

## 3. Sơ đồ: khi một task nhận & chạy (atomic checkout)

```mermaid
sequenceDiagram
    participant U as Người / Agent
    participant API as Control plane
    participant ISS as Task (issue)
    participant WS as Execution workspace

    U->>API: Nhận task (assign)
    API->>ISS: set assignee (single-assignee)
    Note over ISS: checkout_run_id được gán cho đúng 1 run
    API->>WS: cấp workspace riêng (clone repo, tạo branch từ base)
    WS-->>API: branchName, baseRef
    Note over WS: git ops trong 1 workspace được tuần tự hóa<br/>(scheduler + lifecycle lock)
    U->>WS: chỉnh sửa, commit trên branch riêng
    WS->>API: deliver → push branch / mở PR
    Note over ISS: nếu task bàn giao sang người,<br/>run cũ mất quyền (issue_handed_off)
```

## 4. Hai chế độ workspace

| Chế độ | Cách chia repo | Rủi ro đụng nhau |
| --- | --- | --- |
| **Isolated workspaces bật** (`enableIsolatedWorkspaces`) | Mỗi task → workspace + branch riêng | Thấp nhất — cô lập hoàn toàn khi chạy |
| **Không bật** | Task có thể dùng **workspace mặc định của project** | Cao hơn — chia sẻ working tree; nên tránh 2 agent chạy đồng thời trên cùng workspace đó |

## 5. Những điểm app **đảm bảo** vs **không đảm bảo**

**Đảm bảo**
- Mỗi task một assignee; một task tại một thời điểm chỉ bị checkout bởi một run.
- Mỗi task (khi isolated) có checkout + branch riêng → không đè file lúc chạy.
- Git ops trong cùng một workspace được tuần tự hóa.
- Branch do runtime tạo được đánh dấu để dọn dẹp mà không đụng branch của người.
- Mọi thao tác thay đổi được ghi activity log; hành động quản trị qua approval gate.

**Không đảm bảo (cần quy ước vận hành)**
- Không khóa cả repo; conflict giữa các branch phải xử lý ở tầng PR/merge.
- Sửa cùng field của một task/project đồng thời → last-write-wins, không khóa từng field.
- Nếu tắt isolated workspaces và cho nhiều task dùng chung workspace mặc định → có thể đụng working tree.

## 6. Nguồn trong mã (để kiểm chứng)

- Workspace riêng + branch/base theo task:
  `backend/src/services/execution-workspace-repositories.ts`
- Branch do runtime sở hữu:
  `backend/src/services/execution-workspace-branch-ownership.ts`
- Chọn workspace còn dùng được (active/idle, chưa đóng):
  `backend/src/services/task-workspace-selection.ts`
- Tuần tự hóa git + khóa vòng đời:
  `backend/src/services/workspace-git-operation-scheduler.ts`,
  `backend/src/services/execution-workspace-lifecycle-lock.ts`
- Deliver branch/PR:
  `backend/src/services/github-workspace-delivery.ts`
- Single-assignee & bàn giao quyền:
  `backend/src/run-task-ownership.ts`
- Approval gates:
  `backend/src/services/issue-approvals.ts`
- Workspace mặc định của project:
  `backend/src/services/project-default-workspace.ts`
- Bật/tắt isolated workspaces & tab Workspaces: `frontend/src/pages/ProjectDetail.tsx`
  (`enableIsolatedWorkspaces`)
