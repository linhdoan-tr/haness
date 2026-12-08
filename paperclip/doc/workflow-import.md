# Portable workflow import

Workflows > Import workflows accepts versioned JSON bundles, validates and
previews nodes/edges/commands, supports selecting and renaming workflows and
mapping each role to an existing company agent, then creates drafts atomically.
The API is `POST /api/companies/:companyId/workflow-definitions/import` with
`{ bundle: { format: "paperclip-workflows", version: 1, workflows: [...] }, bindings: { role: agentId } }`.

The shared import schema requires one Start/End, acyclic reachable graphs,
unique node/edge IDs, valid references, explicit executable content and supported
runtime names. Bound agent IDs and unresolved subflows are rejected in portable
files; local agent identities enter only through validated request bindings.
The UI accepts up to 30 JSON files totaling 1 MiB; a bundle has at most 30
workflows and the shared schema also enforces the serialized 1 MiB bundle limit.
An entry contains `key`, `name`, `taskType`, optional `description` and `graph`.

The route requires company access and a board actor. The service locks the
company row while checking names, validates assigned agents within that company,
inserts all drafts and their audit records in one transaction, then publishes
activity notifications after commit. Existing case-insensitive names produce
409 without modifying records. Import is not an upsert or execution action;
users can rename or deselect collisions. There are no schema migrations.

Unbound roles remain drafts and are reported as warnings. Agent mapping does
not infer BMAD roles from names or guarantee provider availability. Actual task
execution still uses its normal workspace, checkpoint, identity, budget and
human-gate mechanisms. Command/integration nodes require execution approval.

Twelve ready-to-import SDLC definitions and an operator guide live in
`frontend/public/workflow-templates/sdlc/`. `all-workflows.json` includes all of
them; individual files use the same envelope. Generate JSON from
`scripts/generate-sdlc-workflows.mjs`. Definitions specify real verification
runner preparation, command evidence, independent verdicts and human acceptance.
They are stack-neutral: the agent implements the verification wrapper using
actual repository tools and supplied acceptance criteria. They do not provision
Paperclip Project records or execute deployment/production changes.

Run focused schema and transactional service tests from the Paperclip root:

```powershell
node node_modules/vitest/vitest.mjs run --config backend/vitest.workflow-import.config.ts
```

Tests use an isolated in-memory transaction double for import behavior, not a
live PostgreSQL acceptance environment. Template/schema success is not proof
that all workflows executed against real model, scanner, load-test or CI services.
