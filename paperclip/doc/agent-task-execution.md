# Agent task execution and Execution Center

Agent Tasks owns the workflow contract, human decisions and execution evidence.
`agent-task-graph.ts` compiles the frozen workflow into LangGraph;
`agent-task-runtime.ts` owns run leases, checkpoint lifecycle and step execution;
`agent-task-workspace.ts` owns isolated Git workspaces and portable bundles.
Provider-specific DSH JSON parsing remains under `adapters/deepseek-harness`.
The core issue engine continues to own its own agent admission and governance.

## Running a workflow

Configure the project's local Git workspace and select the task's repository/base
branch. A run freezes the task specification and expanded workflow graph. Later
edits do not rewrite an active run. Existing runs without this versioned snapshot
fail with `LEGACY_RUN_REQUIRES_NEW_RUN` when recovery is attempted; start a new run.

The project repository stays on its current branch. Each run gets a separate
`codex/task-<run-id>` worktree, and each executable step gets its own worktree.
Completed changes are committed on those local execution branches and merged
serially into the run branch. Nothing is pushed automatically. Merge conflicts
stop execution and retain the branches for inspection.

An approval node persists a human wait and resumes into its actual successor.
Command and integration nodes also require a human decision before side effects.
Their command/endpoint is visible before approval. Rejecting cancels the run and
task. Agent actors cannot approve, reject or supply human answers. These actions
are company-scoped, transactional and activity-logged.

When a step produces blocking questions, the model output is retained. Answering
every question resumes the same graph with the answers in downstream context;
finished model/tool work is not replayed just to collect the answers.

Approval of proposed child tasks requires an execution workflow in the same
company. Children retain the project/repository/branch context and their declared
DAG dependencies. A cycle or invalid workflow rejects approval. Task creation and
linking to its originating step share the approval transaction. The event-driven
scheduler admits ready children, respects the per-company concurrency limit and
waits for dependencies. Set `PAPERCLIP_AGENT_TASK_AUTO_RUN=0` to opt out; the
concurrency setting is `PAPERCLIP_AGENT_TASK_AUTO_RUN_CONCURRENCY` (default 2).
No idle polling is installed. Admission and executable steps use the existing
budget service to respect company/project/agent pauses and hard stops.

Failed verification settles the run as failed and blocks the task. Its verdict remains
visible; it cannot be approved into success. Change the task back to a preparation
status to revise its specification, then start a new run.

## Executable node semantics

- Agent: DSH with tools in the step workspace, or explicitly selected text-only
  Direct DeepSeek. Engine mode passes project, bound agent and workspace override
  into a real core issue. The underlying issue is linked in Execution Center.
- Command: the approved command actually runs in the step workspace. Stdout,
  stderr, exit code and timing are recorded. Nonzero/unknown exit codes stop the
  workflow. Timeouts terminate the local process tree. Side effects are not
  automatically retried.
- Integration: an approved HTTP GET/POST to the configured endpoint, or an
  approved command when no endpoint is configured. POST includes run context and
  an idempotency key. Redirects are rejected; HTTP failure stops the workflow.
- Subflow: another company workflow, expanded and frozen at start. Recursive or
  oversized expansion fails explicitly. Nested Start/End nodes do not start early
  or terminate the parent workflow.
- Condition: exact outgoing labels determine the selected branch; an unknown
  model response fails rather than silently choosing the first edge.
- Parallel/join: separate branch execution with a barrier for required parents.
  An unresolved activated dependency prevents successful completion. Unselected
  branches are marked skipped.
- Verification: requires a structured passing verdict. Missing or failing
  evidence blocks completion and cannot be converted into success by approval.
  Command test results and model review verdicts remain distinct evidence.

The designer's retry field is disabled until safe retry policies exist; it does
not promise automatic retries for arbitrary side effects. The configured timeout
bounds commands/integrations and model calls, subject to provider hard limits.

## Durable recovery and its limits

The server passes its resolved database connection to the checkpointer, including
embedded database configurations. `PAPERCLIP_AGENT_TASK_CHECKPOINT_URL` overrides
that connection when configured. A PostgreSQL initialization error stops execution
with `CHECKPOINT_UNAVAILABLE`; it never silently falls back to memory.

Memory mode requires the explicit development opt-in
`PAPERCLIP_AGENT_TASK_ALLOW_VOLATILE=1` without a database connection. The UI labels
it as volatile. The default requires durable checkpoints.

Run admission locks the task row. A worker atomically claims a renewable lease,
using PostgreSQL time to avoid host clock skew. Lease-fenced step writes and
cancellation prevent a displaced worker from publishing a competing result.
Startup recovery watches only queued/running runs at their lease deadlines.
Checks stop when the run settles. Shutdown stops scheduling, cancels workers,
releases leases and closes checkpoint pools.

A step interrupted during a possible side effect waits for explicit recovery
authorization. It is not replayed automatically on another worker. Completed
steps return their recorded result instead of repeating work.

After integration, the run's Git branch is bundled, hashed and saved through the
configured StorageService. A different machine can restore a verified bundle.
Local-disk storage requires a shared/mounted location to work across machines;
independent local disks do not provide distributed recovery. Execution Center
shows the actual snapshot storage provider. Bundles are capped at 128 MiB;
individual recorded artifacts at 20 MiB and 100 files per step. Cross-machine
recovery still requires a compatible worker, shared PostgreSQL/object storage and
an actual two-machine acceptance run. A graph checkpoint does not restore a
terminal process or prove that an external side effect happened exactly once.

## Observability

Execution Center is the task's full-width Execution tab. Select a graph node to
inspect Inputs, Outputs, Changes, Verification, Artifacts and Runtime. Its
activity timeline records decisions, starts, completion and recovery. Child tasks
link to their executions. File artifacts retain hashes and stored bytes;
company-scoped downloads verify the hash before returning the file.

DSH's committed JSON stream supplies actual tool-call inputs/results and token
usage when complete. Reasoning events are discarded. A missing final event fails
explicitly. Core-engine steps also expose normalized runtime event messages and
their underlying issue. Unknown metrics are shown as unrecorded, not as zero cost.

## Focused verification

Run from the repository root:

```sh
pnpm exec vitest run --config backend/vitest.agent-tasks.config.ts
```

The API acceptance suite requires `PAPERCLIP_TEST_POSTGRES_ADMIN_URL`. It creates
and drops a disposable database using the existing DB test helper; it does not
weaken authentication or mutate the running application's business records.
The durable checkpointer test additionally uses `DATABASE_URL` when supplied.
Without these variables, the corresponding integration tests report skipped.
`PAPERCLIP_EXECUTION_EVIDENCE_DIR` optionally saves the actual test API responses
for visual inspection; these snapshots are working evidence, not production data.

Coverage includes concurrent admission, human continuation with/without child
proposals, tenant/actor denials, automatic child scheduling, real commands,
verified downloads, approved HTTP requests, company pauses, isolated worktrees,
deletion diffs, portable-bundle restore/integrity checks, subflow boundaries,
join/condition behavior, DSH projection and PostgreSQL checkpoint reconstruction.
A passing local suite does not replace required CI or physical-machine/provider
acceptance.

## Local DSH checkout launch

The DeepSeek Harness adapter, its setup check and direct Agent Task execution
share a launcher resolver. With no custom command (or `command: dsh`), it uses
`adapterConfig.dshDir`, then `DSH_DIR`, then the sibling `deepseek-harness`
checkout. If no checkout exists, it uses the installed `dsh` command in PATH.
An explicitly configured invalid checkout fails rather than choosing another.
A custom `adapterConfig.command` takes precedence.

A checkout is launched with the current Node executable, its CLI source entry,
and an absolute file URL for the checkout's `tsx/esm` loader. This works when
the process cwd is a project worktree rather than the DSH source directory.
Install checkout dependencies first. Setup reports a missing loader or invalid
checkout path directly; no global `dsh` installation is needed for this layout.
The probe confirms launcher availability; Kiro credential testing remains in
Agents > Profile and a real model execution is a separate check.

## BMAD configuration in agent management

Agent detail shows a BMAD-METHOD panel with the actual saved role, persona,
usage guidance and workspace asset location. The panel can save a new agent role
through the existing company-scoped agent update API; unsaved configuration
changes disable this separate role editor. Agent names and custom titles never
select a BMAD persona. The roster marks BMAD roles with a badge, and creation
shows the selected persona's guidance.

The UI calls a BMAD role configured for a future run only when the adapter is
`deepseek_harness`. Other adapters show that automatic loading is unsupported.
This is configuration metadata, not proof of injection: execution logs still
report successful materialization or a skipped BMAD injection. The panel does
not represent BMAD assets as installed Paperclip skills or change agent trust.

## Agent Skills and BMAD role inventory

Skills is visible in the agent navigation. The first section lists the saved
BMAD role's prompt commands and declared tasks/templates/checklists/data/utils,
read from the same shipped role definition that the DSH adapter uses. Map-style,
list-style, nested and multiline commands are parsed as YAML in the frontend.
Each resource is checked against the manifest file inventory; missing resources
are visible rather than presented as installed. The full role definition remains
inspectable. The catalog is fetched through `GET /api/agents/:id/bmad`, with the
same agent read authorization as the existing Skills API; the full BMAD bundle
is not included in the frontend build.

Additional library skills retain the existing assignment/version/sync UI below.
BMAD methods are role-owned and not per-skill toggles. The DSH adapter currently
loads the BMAD bundle but does not implement the separate Paperclip `listSkills`
management interface; the UI displays that limitation. Reading the role inventory
must not imply that arbitrary library skills are automatically loaded by DSH,
or that a method command was executed or an asset was loaded in a particular run.

## Portable DSH agent import

Agents > Agent > Import agents validates a `paperclip-agents` v1 JSON bundle,
previews role/capabilities/instructions and imports selected agents sequentially
through the existing `/companies/:companyId/agent-hires` API. Hiring permissions,
approval policy, managed instruction materialization and lifecycle checks remain
owned by that API. This is deliberately not raw row insertion or an atomic batch.
Per-agent success/approval/error is retained in the dialog, processing stops on
failure and completed hires are not repeated during the same dialog session.
After a failed request, inspect server state before retry because the existing
hire path can perform preparation before returning an error.

The portable schema permits only DSH and a narrow non-secret adapter config.
Deployment gateway/model overrides and an existing manager are selected in the
UI. Role instructions use managed AGENTS.md; the adapter reads its configured
instructionsFilePath before launch and retains that content when prepending RAG.
Missing configured instructions fail before spawn. Imported metadata carries a
workflowRole marker; workflow import suggests a unique healthy imported DSH
agent for that exact role, never from its display name. Suggestions are editable.

Files in `frontend/public/agent-templates/sdlc` provide nine workflow-role agents
and five optional product/process/design/operations specialists. Generate JSON
with `scripts/generate-sdlc-agents.mjs`; see the shipped README for mapping and
setup. Import does not install Kiro credentials or prove runtime availability.
