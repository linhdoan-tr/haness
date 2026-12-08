# Agent task specification and project tracking

Project Tasks loads every page of the company-scoped project task list before
computing status counts and project completion. Completion counts tasks whose
status is `completed`; cancelled tasks remain in the denominator. Search, priority
filters, status groups and sorting operate on this project collection.

The list API returns `lastRunProgress` for each task with a run. Its `completed`
count includes completed and skipped steps, and `total` includes every persisted
step in the latest run. This measures workflow execution, independently of task
acceptance. A failed run can have completed steps; it is never counted as a
completed task solely because those steps ran. The project list refreshes while a
latest run is queued or running and stops periodic refresh when none are active.

The task specification accepts optional `inputs[].name` for attachment filenames
and `outputDescriptions`, a map from selected output names to instructions (up to
4,000 characters per description). Existing specifications remain compatible.
The execution brief includes input references, selected outputs, their detailed
instructions and the verification command. These fields are stored in the
existing JSON specification; no database migration is needed.

Task detail supports dropping or choosing multiple files through the existing
company asset upload endpoint. Successful uploads become named Attachment input
references. Save changes persists those references in the task specification;
saving and starting a run are disabled during upload. Per-file upload failures
are displayed without discarding successful uploads. Uploaded references can be
opened or removed from the specification. Existing URL/path inputs remain
supported. A task already linked to a project displays that project as disabled
in Links & context, matching the project-scoped creation dialog.

Execution lifecycle, checkpoints, node semantics and the Execution Center are
documented in [agent-task-execution.md](agent-task-execution.md).

Task detail uses the saved task's project as its navigation parent. Back to
project tasks and the Tasks breadcrumb target the project's Tasks tab
(`/projects/:projectRef/issues`), with a UUID fallback while project metadata
loads. Tasks without a project return to the global Agent Tasks page.
