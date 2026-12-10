# Project Workspace Hub

This implements the first working foundation and local execution slice of
`project-workspace-handoff.zip`, specification v1.0 (09 December 2026). The offline
HTML is a layout and behavior reference. Its simulated numbers, authentication,
revocation, connectors and orchestration are not implementation evidence.

## Ownership and compatibility decision

The Hub extends the existing Paperclip project, profile and Agent Task modules.
There is no global Workspace menu, second scheduler or parallel project store.
Company/project authorization and privacy use the native authorization service.
Workspace publication uses the existing profile version pointer. Agent Tasks own
run admission, leases, command execution and step evidence. Storage retains its
existing provider interface. Git remains an optional resource inside a directory
workspace; the Hub does not change a directory into a Git repository.

Native roles remain authoritative: project privacy owners and company
owners/admins manage configuration approvals, publication, rollback, revocation
and evidence acceptance. Users with native workspace-write permission may propose
drafts. Governed context admission currently requires a human requester; delegated-agent
admission remains unverified and is blocked. Local Board can resume only when the
current backend explicitly allows local-trusted mode; a stored snapshot cannot
restore that authority in authenticated mode.

The context role selector is a selection default, not an authorization
grant. A six-role Hub membership system has not replaced native membership.

| Capability | Current implementation | Boundary |
| --- | --- | --- |
| Profile versions | Existing profile/version tables, row-locked publication | Legacy profiles continue to work; governed drafts require an exact approved change |
| Configuration review | Request stores immutable config/hash/revision/base version; independent reviewer by policy | Changing a draft invalidates its old approval |
| Rollback | A new draft from an old version; normal review/publication produces a new version | Never rewrites an old version or live deny state |
| Context | Immutable PostgreSQL preview, canonical JSON SHA-256, source fingerprint and token estimate | External connectors are references, not certified retrieved context |
| Admission | Re-resolve preview, compare hash, lock task/security state, deduplicate request, freeze snapshot | Existing Paperclip execution remains the only runner |
| Isolation | Separate directory copies for run and step | A directory copy is not an OS/container security boundary |
| Revocation | Independent project auth epoch and revoked-version IDs | Checks before steps/publication/download and on the existing active-run heartbeat; no certified external token revocation SLA |
| Completion | Successful Hub run leaves task awaiting review; independent maintainer accepts exact evidence hash | This local-pilot review is not Git PR/CI/protected-branch certification |
| BMAD / TEA | Existing catalog/runtime integration remains untouched | Production skill materialization/digest enforcement is unverified; mandatory unsupported resources block execution |

## Versioned resource registry

`ProjectWorkspaceProfileConfig.hub` is optional for backwards compatibility.
New profiles created in the Hub editor opt into governance. Resources have stable
IDs, kind, owner, classification, source reference, revision, selection, role
defaults, mandatory flag, verification metadata, repository access/path selectors
and optional pinned digest. Inline instructions/spec documents are materialized
into the context manifest. Other registries retain references and explain their
unavailable execution adapters. The server never runs scripts or visits a URL
just because a resource reference was entered.

Restricted context is excluded and redacted in previews. Non-administrators get
redacted restricted registry metadata and cannot overwrite restricted drafts.
High-risk execution, mandatory external sources and unenforceable path/read-only
requirements fail closed. These controls do not turn a local CLI into a sandbox.
Do not use local pilot execution for untrusted code, restricted material or
production credentials.

## Context and concurrency

Context fingerprints cover the included instructions, resource decisions,
profile/version, role, live epoch, task/workflow and selected source content.
Directory scanning is read-only and rejects symlinks, incomplete reads, special
files and scan/size limits. The runner verifies its newly copied directory
against the confirmed fingerprint before executing. Source exclusions match the
directory runner's heavy/generated directories. A Git commit, when available,
is provenance; the content fingerprint covers uncommitted files as well.

Previews expire after five minutes and are bound to the requesting principal and
task. Start resolves again; it does not receive credentials from the preview.
Publication does not change the configuration of a run already admitted. A
security epoch change is independent and invalidates old authorization. Evidence
review also checks the task acceptance/scope hash frozen at admission; later task
edits cannot be completed using evidence for the old scope. Completed scope must
be reopened as Draft before revision.

Task updates accept `If-Match: "task-<revision>"` or `expectedRevision`. Missing
preconditions return 428, mismatches 412. The UI retains the local draft.
`version` remains the specification schema version; `revision` is the optimistic
edit counter. Profile drafts continue to use `expectedDraftRevision` and return
412 on a lost CAS. Publication races return 409.

Project execution admission accepts `Idempotency-Key` (or `idempotencyKey` in the
typed input). The key is scoped to company and requester. Same key/payload maps
to the same run; changed payload returns 409. The request record and run are
created in one transaction. There is no claim of exactly-once external side
effects. Idempotency records currently retain their run mapping with history;
retention/TTL policy is not implemented.

## API mapping

All routes use the existing authenticated `/api` surface, company boundaries and
project privacy checks. The handoff's `/hub/v1` paths are design names, not a
second deployed API. The narrow OpenAPI contract is in
`openapi/project-workspace-hub.v1.yaml`.

- `GET /projects/:id/workspace-hub`: authorized project tasks, recent runs,
  project activity, live epoch and capability matrix.
- Existing `/projects/:id/workspace-profiles` and version/draft/publish routes
  remain canonical.
- `POST /projects/:id/workspace-profiles/:profileId/changes`: request review.
- `POST /projects/:id/workspace-changes/:changeId/review`: exact-hash decision.
- `POST /projects/:id/workspace-profiles/:profileId/rollback`: prepare draft.
- `POST /projects/:id/context-previews`: resolve authorized published context.
- `POST /projects/:id/workspace-revocations`: revoke a published version.
- `POST /projects/:id/executions/:runId/review`: accept latest successful evidence.
- Existing Agent Task start route accepts context preview ID/hash and optional
  idempotency key. A project with a primary governed baseline cannot bypass it
  through a start with project defaults. Ready children needing new context stay
  unadmitted until a requester confirms that context.

## Verification and remaining production work

Run `pnpm exec vitest run --config backend/vitest.workspace-hub.config.ts`.
The HTTP acceptance suite requires `PAPERCLIP_TEST_POSTGRES_ADMIN_URL` and creates
and drops a disposable database. Fixture identities are explicit test actors;
the running application's authentication is unchanged. Optional
`PAPERCLIP_HUB_EVIDENCE_DIR` records actual acceptance responses for visual review.

Covered journeys include independent configuration review, competing publication,
viewer/cross-project denials, source change after preview, version pinning,
revocation, task CAS, idempotent admission, independent evidence review and stale
change requests. They are local qualification, not production certification.

The following handoff requirements remain outside this slice: per-resource
credential/tool gateways and sandbox enforcement; provider revocation/containment
SLA; quota fairness and shared environment reservations; transactional external
dispatch/outbox reconciliation; real Git/CI/Jira delivery gates; read-only
onboarding discovery; approved-spec compiler and traceability; CRDT/presence;
replayable SSE cursors; and disaster-recovery/load qualification. The capability
matrix and preview blockers expose those boundaries. Do not mark all 28
production acceptance criteria complete on the strength of local-pilot tests.


The HTTP `Request.actor` augmentation is restored in `types/http-actor.d.ts` so
new and existing routes share the actor contract established by authentication.
This is a type declaration, not an authentication bypass. The RAG route test uses
an explicit ESM `.js` import for the same backend typecheck.
