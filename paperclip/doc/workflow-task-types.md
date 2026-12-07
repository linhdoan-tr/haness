# Workflow task types

Workflow Management uses the suggested catalog in
`packages/shared/src/workflow-task-types.ts`. It covers the software lifecycle
and technical operations: engineering, planning and analysis, design and
architecture, quality and testing, security and compliance, data and AI, delivery
and operations, and research and documentation.

The declaration form uses a searchable, grouped picker for both new workflows and
edits. It also offers custom types from the company-visible workflow list and
the current selection. An unmatched search term can be selected as a new custom
type. Blank, duplicate and overlength suggestions are excluded.

`taskType` remains an open string in the existing API contract, with whitespace
trimmed and a maximum length of 120 characters. Existing custom values and the
original suggested labels remain compatible. No database migration is required.
Agent roles, workflow steps and approval settings continue to be configured in
the declaration and designer; task types classify the resulting workflows.

## Agent task consistency

Agent task creation (global Tasks or project Tasks) and task details use the same
catalog and picker. Without a linked workflow the type is independently editable.
Selecting a workflow makes its `taskType` authoritative and locks the task's type
control. Switching workflows changes the effective type; unlinking retains the
last effective type and allows independent editing again.

The task service normalizes the stored type on create and update, including API
requests that submit a contradictory value. List and detail reads resolve the
current workflow type with a company-scoped join, so older inconsistent rows and
later changes to a draft workflow do not produce conflicting API values. The
stored task type is the fallback for an unlinked task. Execution reads through
the same task service. There is no bulk data rewrite or migration.
