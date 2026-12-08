// Generate portable, company-independent SDLC workflow bundles.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "../frontend/public/workflow-templates/sdlc");
mkdirSync(root, { recursive: true });
const definitions = [
  ["01-new-project", "SDLC · New Project", "Environment Setup", "Create an application in an existing configured empty Git workspace; discovery, PRD, architecture, scaffolding, tests and handover.", [
    ["BA", "Discovery and PRD", "Clarify users, problem, measurable success, MVP/out-of-scope, acceptance criteria, NFRs, data classification and constraints. Produce project-brief.md and prd.md. Raise blocking questions instead of guessing requirements."],
    ["Architect", "Architecture and implementation plan", "Inspect the configured repository. Propose stack compatible with team constraints, C4/component design, API/data contracts, ADRs, observability, security, testing and deployment strategy. Produce architecture.md, implementation-plan.md and backlog.md with dependencies and acceptance criteria. This workflow scaffolds code; it does not create the Paperclip Project record."],
    ["approval", "Approve scope, architecture and stack", ""],
    ["DEV", "Scaffold application and implement MVP", "Create the agreed structure, application bootstrap and the approved MVP slice, local example configuration, migrations if required, health checks and automated tests. Never include real secrets. Preserve any existing repository content. Produce reproducible local setup and pinned dependency declarations; report blocked downloads."],
    ["QA", "Build acceptance and smoke suite", "Implement tests against PRD acceptance criteria and basic negative/error paths. Confirm clean setup instructions, failure cases and deterministic test data. Do not expand beyond approved scope."],
    ["Security", "Baseline security review", "Review authentication, authorization, input validation, secret handling and dependencies. Record findings with file references and mitigations. No external scanning or production access."],
  ]],
  ["02-feature-development", "SDLC · Feature Development", "Feature Development", "Deliver a feature with requirements, design, implementation, automated verification, parallel review and acceptance.", [
    ["BA", "Requirements and acceptance criteria", "Refine the task into user stories, business rules, edge cases, compatibility constraints and Given/When/Then acceptance criteria. Trace each criterion to an expected test."],
    ["Architect", "Impact and technical design", "Inspect existing code and define affected components, API/database changes, migration/rollback approach and implementation sequence. Identify dependencies and breaking changes."],
    ["approval", "Approve feature scope and design", ""],
    ["DEV", "Implement feature and tests", "Implement the approved design and regression tests in the current step workspace. Follow repository conventions and preserve public behavior outside scope. Update API contracts and user/developer documentation."],
    ["QA", "Extend acceptance and regression coverage", "Implement missing acceptance, integration, error and boundary tests. Use deterministic data and document mapping from acceptance criteria to test names. Prepare test fixtures without production data."],
  ]],
  ["03-bug-fix", "SDLC · Bug Fix", "Bug Fix", "Reproduce the defect, prove a failing regression, identify root cause, fix minimally and verify surrounding behavior.", [
    ["Investigator", "Reproduce and root cause analysis", "Capture expected/actual behavior, reproducible inputs, affected versions, logs and a causal explanation with code locations. Record uncertainty. If reproduction is impossible, raise blocking questions."],
    ["QA", "Create failing regression", "Add a regression test that fails on the defect before the fix. Record the actual command and failing assertion/output. Do not create an always-failing assertion or mock away the defect."],
    ["approval", "Approve diagnosis and fix scope", ""],
    ["DEV", "Implement targeted fix", "Fix the identified cause with minimal scope. Keep the regression test; add relevant edge/concurrency checks. Document compatibility and rollback implications."],
    ["Reviewer", "Review fix and regression strength", "Review whether the fix addresses the cause, whether the regression would catch recurrence and whether adjacent behavior changed. Resolve findings before handover."],
  ]],
  ["04-testing", "SDLC · Test Strategy and Execution", "Test Execution", "Build and execute a risk-based test plan with traceability, fixtures, automation and a defect report.", [
    ["QA", "Test strategy and requirement traceability", "Inventory requirements, risks, unit/integration/E2E/API test layers, environments, test data, entry/exit criteria and a coverage matrix. Define what cannot be tested and why."],
    ["approval", "Approve test environment and scope", ""],
    ["QA", "Implement reproducible automated suite", "Implement tests, isolated fixtures and environment setup/cleanup. Cover happy, negative, boundary, permission and regression scenarios. Do not weaken assertions to make results pass. Record real defects and reproduction steps."],
    ["Reviewer", "Review test quality", "Check assertions, isolation, flakiness, requirement coverage and whether mocks hide integration failures. Distinguish skipped tests from passed tests; report tool and environment limitations."],
  ]],
  ["05-security", "SDLC · Security Assessment and Remediation", "Security Review", "Threat model, authorized local static/dependency checks, prioritized findings, remediation and retest.", [
    ["Security", "Scope and threat model", "Define owned assets, data flows, trust boundaries, abuse cases, authentication/authorization risks and authorized scan targets. Record severity methodology and required tools. Restrict work to the approved repository and isolated test environments."],
    ["approval", "Approve security scope and scan targets", ""],
    ["Security", "Static and dependency assessment", "Inspect code, dependency manifests, configuration, secret exposure, injection risks, access control and insecure defaults. Use available local scanners and validate findings. Record tool versions, false positives and unavailable checks; do not upload source or secrets to external services."],
    ["DEV", "Remediate confirmed findings", "Fix in-scope findings by severity, add security regression tests and record residual risk, breaking changes and dependency compatibility. Do not suppress findings without justification."],
    ["QA", "Security retest and regression automation", "Create isolated regression checks for confirmed findings and verify permission boundaries, sensitive error handling and unaffected functionality. Preserve before/after evidence without storing secrets."],
  ]],
  ["06-performance", "SDLC · Performance Baseline and Optimization", "Performance Testing", "Define workload/SLOs, capture a reproducible baseline, profile bottlenecks, optimize and compare under identical conditions.", [
    ["Architect", "Workload and performance acceptance", "Define operation mix, concurrency, arrival rate, dataset size, warmup, steady-state duration, throughput, latency percentiles p50/p95/p99, error budget and CPU/memory/DB constraints. Ask for missing numerical thresholds; never invent a passing SLO."],
    ["approval", "Approve isolated load-test target and limits", ""],
    ["QA", "Baseline workload and measurements", "Implement an approved local load generator (for example existing k6/JMeter/Gatling tooling), representative synthetic fixtures and metrics collection. Execute baseline only against the approved isolated target, with duration/concurrency limits and stop conditions. Retain raw baseline output and environment details."],
    ["Investigator", "Profile and identify bottlenecks", "Correlate latency and throughput with CPU, allocation, locks, I/O, query plans, pool sizes and downstream behavior. Separate measurement noise from causes. Produce a ranked, evidence-backed optimization plan."],
    ["DEV", "Implement targeted optimization", "Implement the approved optimization while preserving correctness. Add regression checks and keep the baseline workload/thresholds unchanged. Document expected tradeoffs and rollback."],
  ]],
  ["07-hotfix", "SDLC · Controlled Hotfix", "Hotfix", "Containment proposal, minimal patch, critical regressions and an operator-approved release handover.", [
    ["Investigator", "Incident diagnosis and containment plan", "Record symptoms, impact, timeline, reproduction, likely cause and containment options. Work on repository/test evidence only; do not change production. Define minimal patch and rollback triggers."],
    ["approval", "Approve hotfix scope and rollback plan", ""],
    ["DEV", "Implement minimal hotfix", "Implement the smallest safe fix, a regression test and compatibility checks. Avoid unrelated refactors. Document data repair needs separately for human review."],
    ["QA", "Critical path and targeted regression tests", "Automate reproduction and critical adjacent paths. Include startup/smoke, idempotency and error handling where relevant. Report any omitted broad-suite coverage explicitly."],
  ]],
  ["08-api-integration", "SDLC · API and Integration Delivery", "API Development", "Define API contracts, implement provider/client behavior and verify compatibility, failures and idempotency.", [
    ["BA", "Integration requirements", "Define producer/consumer ownership, business events, data mapping, authorization, failure handling, rate/latency expectations and acceptance criteria. Identify an approved sandbox/test provider."],
    ["Architect", "Contract and resilience design", "Write/update OpenAPI or equivalent schema, versioning, pagination, error model, idempotency, timeout/retry budgets and compatibility tests. Identify secrets/config without real values."],
    ["approval", "Approve API contract and test endpoints", ""],
    ["DEV", "Implement API or integration", "Implement the agreed contract, validation, auth checks, observability and bounded error handling. Never retry non-idempotent operations indiscriminately. Add isolated provider/client contract tests."],
    ["QA", "Contract and failure scenario suite", "Automate successful contracts plus malformed inputs, denied access, duplicate requests, timeouts, rate limits, partial failure and backward compatibility. Use approved sandbox responses and clearly separate mocks from live tests."],
  ]],
  ["09-database-migration", "SDLC · Database Change and Migration", "Database Migration", "Analyze schema/data impact, design reversible migrations and verify on disposable databases with realistic data.", [
    ["DBA", "Schema impact and migration plan", "Inspect current schema, access paths, constraints, transaction isolation, locking, row counts and compatibility. Plan expand/contract sequence, backup, rollback, reconciliation and operational limits."],
    ["approval", "Approve migration plan and disposable test database", ""],
    ["DEV", "Implement migration and application compatibility", "Create versioned migrations and compatible application changes. Preserve data integrity and explicitly separate irreversible changes. Do not run against shared/production databases."],
    ["QA", "Migration and rollback test suite", "Automate upgrade on a disposable database with representative synthetic data, integrity assertions, application compatibility, repeated execution/idempotency where expected and rollback/recovery. Include lock/performance observations and cleanup."],
    ["DBA", "Review migration evidence and rollout readiness", "Review schema diff, reconciliation counts, explain plans, lock duration, rollback feasibility and mixed-version compatibility. Publish a human-operated rollout checklist; do not apply production changes."],
  ]],
  ["10-refactoring", "SDLC · Refactoring and Technical Debt", "Refactoring", "Characterize behavior, define a bounded design change, refactor with compatibility checks and review maintainability.", [
    ["Architect", "Refactoring scope and invariants", "Identify the concrete maintainability problem, affected modules, behavioral/API invariants and measurable completion criteria. Avoid speculative abstractions; document compatibility constraints."],
    ["QA", "Characterization tests", "Add meaningful tests for behavior that must be preserved before refactoring. Capture edge cases and external contracts; do not mirror implementation details."],
    ["approval", "Approve refactoring boundaries", ""],
    ["DEV", "Refactor in bounded steps", "Apply the agreed change while keeping characterization tests valid. Preserve public behavior and data formats; update relevant documentation and remove obsolete code only within scope."],
    ["Reviewer", "Maintainability and compatibility review", "Check dependency direction, API compatibility, complexity, duplication and test quality. Confirm the original technical-debt objective is met with evidence."],
  ]],
  ["11-cicd", "SDLC · CI/CD Pipeline Engineering", "CI/CD", "Design and validate build/test/package pipelines, permissions, artifact handling and recovery without automatic deployment.", [
    ["Architect", "Pipeline requirements and trust model", "Inspect repository tooling and CI provider. Define required build/test/security checks, caching, artifacts, branch policy, secret boundaries and release approvals. Keep untrusted PR code away from privileged secrets."],
    ["approval", "Approve CI permissions and publishing boundaries", ""],
    ["DEV", "Implement pipeline configuration", "Create/update provider-native pipeline files and reproducible local equivalents. Pin important tools/actions, minimize permissions, set timeouts and keep publish/deploy jobs manual or protected. Do not push or publish artifacts remotely."],
    ["QA", "Validate pipeline syntax and local commands", "Use installed validators and execute build/test/package equivalents locally. Cover failure propagation, missing-secret behavior and artifact paths. Clearly report checks requiring real CI that were not executed."],
  ]],
  ["12-release", "SDLC · Release Readiness and Handover", "Release", "Validate acceptance, package locally, review security/migration evidence and produce release/rollback handover for operators.", [
    ["BA", "Release scope and acceptance matrix", "Inventory delivered changes and link each to acceptance/test evidence, known issues, dependencies and excluded scope. Identify release blockers and required owners."],
    ["QA", "Release regression and packaging preparation", "Prepare reproducible release verification, smoke/regression checks and local package integrity checks. Specify versions, environment configuration, migration preconditions and feature flags. Do not deploy or publish."],
    ["Security", "Residual risk and configuration review", "Review relevant security evidence, dependencies, secret/config handling and unresolved findings. Record risk acceptance required from humans; do not mark missing scans as passed."],
    ["Writer", "Release notes and rollback runbook", "Produce release notes, operator deployment checklist, health/smoke checks, monitoring thresholds and rollback/runbook. Explicitly list manual approvals and environment-specific commands without executing production actions."],
  ]],
];
const common = "Read the frozen task objective, scope, acceptance criteria and upstream artifacts. Inspect the real repository and follow its instructions. Work only in the provided isolated workspace. Do not commit secrets, fabricate test results, push, publish, deploy, or change production. If required requirements, targets, credentials or tools are missing, emit a paperclip:questions fenced JSON array of blocking question strings (and a separate paperclip:assumptions array for non-blocking assumptions) and stop dependent work. Write role outputs under docs/workflows/WORKFLOW_KEY/ using distinct filenames; hand off exact paths and evidence. BMAD activation must continue with the concrete task rather than stopping at a greeting.";
function build([key, name, taskType, description, steps]) {
  const nodes = []; const edges = [];
  function add(type, title, role = "", instructions = "") {
    const id = `n${nodes.length + 1}`;
    nodes.push({ id, name: title, type, role, agentId: null, runtime: ["agent", "verification"].includes(type) ? "DeepSeek Harness" : "", instructions: instructions ? `${common.replaceAll("WORKFLOW_KEY", key)}\n\n${instructions}` : "", outputs: instructions ? `Versioned role artifacts and evidence under docs/workflows/${key}/; exact handoff paths` : "", timeout: type === "command" ? 30 : 60, retries: 0, x: 360, y: 80 + nodes.length * 160 });
    if (nodes.length > 1) edges.push({ id: `e${edges.length + 1}`, from: nodes[nodes.length - 2].id, to: id, label: "" });
    return nodes[nodes.length - 1];
  }
  add("start", "Start");
  for (const [role, title, instruction] of steps) add(role === "approval" ? "approval" : "agent", title, role === "approval" ? "" : role, instruction);
  add("agent", "Prepare fail-closed verification runner", "DEV", `Create .paperclip-workflow/${key}-verify.mjs as a Node ESM wrapper that executes the project's actual required verification commands using child_process with shell:false where possible. Derive commands from repository tooling and the approved task specification; do not guess missing SLOs or scan targets. Missing tools/configuration, skipped required checks, failed assertions or unknown results must produce a nonzero exit code. Save actual stdout/stderr, tool versions, exit codes and summaries under docs/workflows/${key}/verification/. For security include agreed available SAST/dependency/security regression checks. For performance run the same baseline workload against the same isolated environment and compare numerical latency/throughput/error/resource thresholds, preserving raw outputs. For migration use only a disposable database. For release/CI only local build/package checks; do not publish or deploy. Never create an always-success stub or suppress failures.`);
  add("approval", "Review implementation and verification runner before execution");
  const command = add("command", "Execute real verification and collect evidence");
  command.command = `node .paperclip-workflow/${key}-verify.mjs`;
  add("verification", "Independent acceptance and evidence verdict", "QA", "Inspect actual source changes, acceptance traceability and command evidence. Confirm required checks ran and passed, with no missing or skipped required coverage. Distinguish model judgment from command output. Reject absent tools, missing raw measurements, missing security checks or unverified acceptance. For performance compare baseline vs candidate with identical workload and environment; no invented numbers. Emit exactly one paperclip:verdict JSON block with pass, score, feedback and issues; pass=false if any required evidence is absent.");
  add("agent", "Handover and residual risks", "Writer", "Produce handover.md with implemented scope, changed files, setup/use instructions, evidence paths, limitations, residual risks and rollback notes. Reference actual results without claiming CI, deployment or external tests that were not performed.");
  add("approval", "Human acceptance and delivery decision");
  add("end", "Done");
  return { key, name, taskType, description, graph: { nodes, edges } };
}
const workflows = definitions.map(build);
const bundle = workflows => ({ format: "paperclip-workflows", version: 1, workflows });
for (const workflow of workflows) writeFileSync(join(root, `${workflow.key}.json`), JSON.stringify(bundle([workflow]), null, 2) + "\n");
writeFileSync(join(root, "all-workflows.json"), JSON.stringify(bundle(workflows), null, 2) + "\n");
console.log(`Generated ${workflows.length} portable workflow files and all-workflows.json`);
