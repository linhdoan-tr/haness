import { agentTaskScopeHash } from "./agent-task-scope.js";
import { persistedGateFailure } from "./agent-task-outcome.js";
import { workspaceEvidenceHash } from "./project-workspace-review.js";
import { admitWorkspaceContext, assertWorkspaceLiveAccess } from "./project-workspace-context.js";
import { canonicalWorkspaceHash, workspaceActorKey } from "./project-workspace-governance.js";
import { projectWorkspaceProfiles, projectWorkspaceProfileVersions, projectWorkspaceSecurity, projectWorkspaceExecutionRequests } from "@paperclipai/db";
import { resolveDshLaunch } from "../adapters/deepseek-harness/launch.js";
import { mintGatewayToken } from "./kiro/token.js";
import { budgetService } from "./budgets.js";
import { createDshOutputCollector } from "../adapters/deepseek-harness/output-projection.js";
import { requestAgentTaskScheduling } from "./agent-task-signals.js";
import { taskBrief } from "./agent-task-brief.js";
import { profileExecutionBrief, resolveProfileExecution } from "./project-profile-execution.js";
import { execFile, spawn } from "node:child_process";
import { agentTaskService } from "./agent-tasks.js";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  agentTasks,
  agentTaskRuns,
  agentTaskRunSteps,
  agents,
  heartbeatRuns,
  heartbeatRunEvents,
  issues,
  workflowDefinitions,
  type Db,
} from "@paperclipai/db";
import type {
  AgentTaskStepEvidence,
  AgentTaskPriority,
  AgentTaskRunStatus,
  CreateAgentTaskInput,
  ProposedAgentTask,
  StepVerification,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
  StartAgentTaskRunInput,
} from "@paperclipai/shared";
import { AGENT_TASK_PRIORITIES, emptyAgentTaskSpec, workflowGraphSchema } from "@paperclipai/shared";
import { badRequest, notFound, conflict, forbidden } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { persistActivity, publishActivity } from "./activity-log.js";
import { issueService } from "./issues.js";
import {
  queueIssueAssignmentWakeup,
  type IssueAssignmentWakeupDeps,
} from "./issue-assignment-wakeup.js";
import { knowledgeService } from "./rag/service.js";
import type { SearchHit } from "./rag/client.js";
import { executeAgentTaskRun, taskCheckpointer, executionEvent } from "./agent-task-runtime.js";
import { expandSubflows } from "./agent-task-graph.js";
import { debateConfig, orchestrateDebate } from "./agent-task-context.js";
import { dshPool, dshPoolEnabled } from "./dsh/pool.js";
import type { StorageService } from "../storage/types.js";

/**
 * Optional dependencies. The issue-engine path (flag PAPERCLIP_AGENT_TASK_ENGINE)
 * needs a heartbeat handle to wake the assignee so the engine actually runs the
 * issue it creates. The default direct-dsh path needs none of this.
 */
export interface AgentTaskExecutorDeps {
  localTrusted?: boolean;
  heartbeat?: IssueAssignmentWakeupDeps;
  checkpointUrl?: string;
  storage?: StorageService;
}

/**
 * Agent Task executor.
 *
 * Runs an agent task for real: it walks the task's bound workflow graph in order
 * and, for each agent node, calls a real LLM (the bound agent / role as the
 * persona) feeding it the task spec and the outputs of the prior steps. Each step
 * and the run are persisted so progress is trackable end to end.
 *
 * Provider: an OpenAI-compatible chat endpoint read from the environment
 * (DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL, default https://api.deepseek.com, model
 * deepseek-chat). No value is ever logged.
 */

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatResult {
  content: string;
  promptTokens?: number;
  completionTokens?: number;
  toolCalls?: AgentTaskStepEvidence["toolCalls"];
  runtimeEvents?: AgentTaskStepEvidence["runtimeEvents"];
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function providerConfig() {
  const apiKey = process.env.DEEPSEEK_API_KEY ?? process.env.OPENAI_API_KEY ?? "";
  const baseUrl = (process.env.DEEPSEEK_BASE_URL ?? process.env.OPENAI_BASE_URL ?? "https://api.deepseek.com").replace(/\/+$/, "");
  const defaultModel = process.env.DEEPSEEK_MODEL ?? "deepseek-chat";
  return { apiKey, baseUrl, defaultModel };
}

export function agentTaskExecutorConfigured(): boolean {
  return providerConfig().apiKey.length > 0;
}

async function callChat(model: string, messages: ChatMessage[], signal?:AbortSignal): Promise<ChatResult> {
  const { apiKey, baseUrl } = providerConfig();
  if (!apiKey) {
    throw badRequest(
      "No LLM provider configured. Set DEEPSEEK_API_KEY (and optionally DEEPSEEK_BASE_URL) in the server environment to run agent tasks for real.",
    );
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, stream: false, temperature: 0.2 }),
      signal: signal ? AbortSignal.any([controller.signal,signal]) : controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Provider responded ${response.status}: ${detail.slice(0, 500)}`);
    }
    const data = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content ?? "";
    return {
      content,
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage?.completion_tokens,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export const DIRECT_RUNTIME_LABELS = new Set(["direct deepseek", "direct", "direct-deepseek"]);

/**
 * The deepseek-harness (dsh) agent is the default runtime: every node runs through
 * dsh unless it explicitly opts into the plain "Direct DeepSeek" chat call.
 */
function isDshRuntime(runtime: string | null | undefined): boolean {
  return !runtime || !DIRECT_RUNTIME_LABELS.has(runtime.trim().toLowerCase());
}

/**
 * Read a var from the environment, falling back to the project's .env file.
 * dotenv only loads .env at server boot, so a value added later is missing from
 * process.env until a full restart; reading the file makes the executor robust.
 */
function envOrDotenv(...names: string[]): string {
  for (const name of names) {
    const v = process.env[name]?.trim();
    if (v) return v;
  }
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, ".env"),
    path.join(cwd, "..", ".env"),
    path.join(cwd, "..", "..", ".env"),
  ];
  for (const file of candidates) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const name of names) {
      const match = text.match(new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, "m"));
      if (match) {
        const value = match[1].trim().replace(/^["']|["']$/g, "").trim();
        if (value) return value;
      }
    }
  }
  return "";
}

/** Gateway coordinates for dsh's model route (kiro-gateway, OpenAI/Anthropic-compatible). */
function gatewayConfig() {
  return {
    url: envOrDotenv("PAPERCLIP_DSH_GATEWAY_URL", "KIRO_GATEWAY_URL"),
  };
}

/**
 * Engine mode: run each agent step through Paperclip's core issue engine (a real
 * issue + run, with the engine's workspace, claim/lease, crash recovery, governed
 * approval, monitor, budget and activity) instead of spawning dsh directly. Opt-in
 * and off by default so the direct-dsh path stays the shipping behavior. Read via
 * envOrDotenv because dotenv only loads .env at boot. Truthy values: 1/true/yes/on.
 */
function engineEnabled(): boolean {
  const v = envOrDotenv("PAPERCLIP_AGENT_TASK_ENGINE").toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** The adapter type of the system agent that runs engine-mode steps via dsh. */
const ENGINE_AGENT_ADAPTER_TYPE = "deepseek_harness";
const ENGINE_AGENT_NAME = "Agent Task Runner";
/**
 * Agent statuses a runner may be reused in: it must be both assignable and
 * invokable so issue.create accepts it and the engine actually runs it. Excludes
 * "terminated"/"pending_approval" (not assignable) and "paused" (assignable but
 * never runs). Mirrors agent-eligibility's invokable set.
 */
const ENGINE_AGENT_REUSABLE_STATUSES = ["idle", "active", "running", "error"];
/** Heartbeat run statuses after which no further work happens on the run. */
const HEARTBEAT_RUN_TERMINAL_STATUSES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);

/**
 * Agents running a workflow can PROPOSE follow-up tasks. A step's agent may end its
 * reply with ONE fenced block of this exact form, holding a JSON array of fully
 * specified task descriptors; the executor records them as proposals on the step.
 * They are NOT created until a human approves the run (see approve/reject), so an
 * agent never adds tasks to the board on its own. Capped so one step can't flood it.
 */
const SPAWN_TASKS_FENCE = /```paperclip:tasks\s*\r?\n([\s\S]*?)```/i;
const QUESTIONS_FENCE = /```paperclip:questions\s*\r?\n([\s\S]*?)```/i;
const ASSUMPTIONS_FENCE = /```paperclip:assumptions\s*\r?\n([\s\S]*?)```/i;
const MAX_SPAWNED_TASKS_PER_STEP = 20;
const SPAWN_PROTOCOL_PROMPT = [
  "",
  "If — and only if — your work naturally breaks down into separate, individually trackable pieces of work that should each become their own task, PROPOSE them at the VERY END of your reply inside one fenced block exactly like this (omit the block entirely when there are none). A human reviews and approves these before any task is created, so make each proposal a complete, self-contained specification — not a one-line stub:",
  "",
  "```paperclip:tasks",
  "[",
  "  {",
  '    "key": "short-stable-slug",',
  '    "title": "Short imperative task title",',
  '    "priority": "medium",',
  '    "dependsOn": ["keys-of-tasks-that-must-finish-first"],',
  '    "objective": "1-2 sentences: the outcome this task must deliver and why.",',
  '    "scope": "Concrete work included: the files/components/endpoints/behaviours to build. Be specific.",',
  '    "exclude": "What is explicitly out of scope for this task (handled elsewhere).",',
  '    "expect": "The expected behaviour / result when this task is done.",',
  '    "criteria": "Acceptance criteria as a checklist the reviewer can verify."',
  "  }",
  "]",
  "```",
  "",
  'Rules: valid JSON array; "key", "title" and "objective" required; "key" is a unique lowercase slug used for ordering; "dependsOn" lists the keys of tasks in THIS same list that must be completed before this one can start (use [] when it can start immediately, and order the array so true dependencies form a DAG — no cycles). Tasks with no unmet dependencies can run in parallel. Fill every field with real, specific content (no placeholders); "priority" one of low | medium | high | critical; keep each task atomic. Do not wrap the block in extra prose.',
].join("\n");

/**
 * Hybrid missing-info policy: a step that lacks BLOCKING information should raise
 * questions (→ the task goes `needs_input` and the run stops for a human) rather
 * than guess; for MINOR gaps it proceeds and records the assumptions it made.
 */
const CLARIFICATION_PROTOCOL_PROMPT = [
  "",
  "Missing information policy:",
  "- If you are missing information that BLOCKS you from doing this step correctly (a decision only a human can make, a critical unknown you cannot safely assume), do NOT guess. List the specific questions in a fenced block and keep the rest of your output minimal:",
  "",
  "```paperclip:questions",
  '["First blocking question?", "Second blocking question?"]',
  "```",
  "",
  "- For MINOR gaps you can reasonably fill yourself, proceed with sensible, clearly-stated assumptions and list them (do not stop for these):",
  "",
  "```paperclip:assumptions",
  '["Assumed X because Y", "Assumed Z"]',
  "```",
  "",
  "Only raise a question when it is genuinely blocking. Each block, when present, must be a valid JSON array of strings.",
].join("\n");

/**
 * A `verification` node is a first-class QA/review gate: the agent judges all the
 * work produced so far against the task's acceptance criteria and ends with ONE
 * structured verdict block. A failing verdict surfaces the run for human review
 * and its feedback is injected into the next run (the verify/feedback loop).
 */
const VERIFY_FENCE = /```paperclip:verdict\s*\r?\n([\s\S]*?)```/i;
const VERIFY_PROTOCOL_PROMPT = [
  "",
  "You are the VERIFICATION gate for this task. Judge ALL the work produced so far strictly against the task's Acceptance criteria and Expected behavior. Point out concrete gaps; do not be lenient.",
  "End your reply with EXACTLY one fenced verdict block:",
  "",
  "```paperclip:verdict",
  '{"pass": true, "score": 90, "feedback": "What is solid and what (if anything) must change. When pass is false, give specific, actionable fixes the next attempt can act on.", "issues": ["Concrete unmet criterion or defect", "..."], "route": "Name of the step to send the work back to"}',
  "```",
  "",
  'Rules: the block is a valid JSON object; "pass" is a boolean (false if ANY acceptance criterion is unmet or cannot be confirmed); "score" is an integer 0-100; "feedback" is a short paragraph; "issues" is a list of specific problems (empty [] when pass is true). When pass is false, set "route" to the exact name of the step whose output must be fixed — use one of the "### <name>" step headers shown above; omit "route" (or leave it empty) to let the system pick. Do not wrap the block in extra prose.',
].join("\n");

/**
 * RAG enrichment (feature 4) is on by default; set PAPERCLIP_AGENT_TASK_RAG to
 * 0/false/off/no to disable injecting Second-Brain knowledge into step prompts.
 * It is always best-effort and fail-silent, so a missing rag-service never breaks a run.
 */
function ragEnabled(): boolean {
  const v = (process.env.PAPERCLIP_AGENT_TASK_RAG ?? "").trim().toLowerCase();
  return v !== "0" && v !== "false" && v !== "off" && v !== "no";
}

/** Run a single model call through dsh (default) or the direct chat endpoint. No engine. */
async function callModel(useDsh: boolean, model: string, system: string, userMsg: string, cwd?: string, signal?:AbortSignal, userId?: string | null): Promise<ChatResult> {
  return useDsh
    ? runViaDsh(system, userMsg, cwd, signal, userId)
    : callChat(model, [
        { role: "system", content: system },
        { role: "user", content: userMsg },
      ], signal);
}

/** Parse a `paperclip:verdict` block into a structured verification result (null if absent/malformed). */
function parseVerification(output: string): StepVerification | null {
  const match = VERIFY_FENCE.exec(output);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1].trim());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    return {
      pass: obj.pass === true,
      score: typeof obj.score === "number" && Number.isFinite(obj.score) ? Math.max(0, Math.min(100, Math.round(obj.score))) : null,
      feedback: typeof obj.feedback === "string" ? obj.feedback.slice(0, 4000) : "",
      issues: Array.isArray(obj.issues)
        ? obj.issues.filter((v): v is string => typeof v === "string").map(v => v.slice(0, 500)).slice(0, 30)
        : [],
      route: typeof obj.route === "string" && obj.route.trim() ? obj.route.trim().slice(0, 200) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Run one step through the deepseek-harness (dsh) agent: `dsh --profile headless`
 * reads the task on stdin, does the work as a real agent (tools included), and
 * prints the final answer to stdout. The agent still uses DeepSeek under the hood,
 * so DEEPSEEK_API_KEY must be present in the environment.
 */
async function runViaDsh(system: string, prompt: string, cwd?: string, signal?:AbortSignal, userId?: string | null): Promise<ChatResult> {
  const launch = resolveDshLaunch();
  const dshDir = launch.sourceDirectory || process.cwd();
  const profile = process.env.PAPERCLIP_DSH_PROFILE?.trim() || "headless";

  // dsh routes model calls through kiro-gateway (OpenAI-compatible → Kiro/Claude),
  // not the DeepSeek API. dsh's default "deepseek-official" route can't reach it, so
  // we overlay a pi-ai (openai-completions) provider route pointed at the gateway and
  // make it the default model. The gateway key is read from KIRO_GATEWAY_API_KEY.
  const { url: gatewayUrl } = gatewayConfig();
  if (!userId) throw badRequest("A Paperclip user is required to execute with a Kiro profile.");
  if (!gatewayUrl) throw badRequest("Set PAPERCLIP_DSH_GATEWAY_URL to the tenant-enabled Kiro gateway.");
  const gatewayKey = mintGatewayToken(userId);
  const model = process.env.PAPERCLIP_DSH_MODEL?.trim() || "claude-sonnet-4.5";

  // Warm pool (opt-in via PAPERCLIP_DSH_POOL): reuse a persistent `dsh --profile acp`
  // worker over ACP instead of spawning (and tsx-transpiling) a fresh process per
  // call. Same ChatResult contract; falls through to the spawn-per-call path below
  // when disabled. Worker keyed per (user, model) so the per-user gateway token stays
  // single-user; cwd is passed per ACP session, cancel maps to session/cancel.
  if (dshPoolEnabled()) {
    const text = `${system}\n\n---\n\n${prompt}`;
    const { content } = await dshPool().run({
      key: `${userId}:${model}`,
      model,
      gatewayUrl,
      gatewayKey,
      text,
      cwd: cwd || "",
      signal,
    });
    return { content };
  }

  // Isolated, disposable dsh home per run so state never leaks between runs.
  const dshHome = await mkdtemp(path.join(os.tmpdir(), "paperclip-dsh-home-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: dshHome,
  };
  if (gatewayUrl) env.PAPERCLIP_DSH_GATEWAY_URL = gatewayUrl;
  if (gatewayKey) {
    env.PAPERCLIP_DSH_GATEWAY_API_KEY = gatewayKey;
    env.KIRO_GATEWAY_API_KEY = gatewayKey;
  }

  const args = [...launch.prefixArgs, "--profile", profile];
  if (gatewayUrl) {
    const patchPath = path.join(dshHome, "paperclip-gateway.patch.yml");
    const patchYaml = [
      "- insert:",
      "    - id: llm-pi-ai-kiro-gateway",
      "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
      "      config:",
      "        provider: kiro-gateway",
      "        displayName: Kiro Gateway",
      "        apiKeyEnv: KIRO_GATEWAY_API_KEY",
      "        api: openai-completions",
      `        baseURL: ${JSON.stringify(gatewayUrl)}`,
      "        models:",
      `          - id: ${JSON.stringify(model)}`,
      "            contextWindow: 200000",
      "- id: agent-default-model",
      "  config:",
      "    provider: kiro-gateway",
      `    model: ${JSON.stringify(model)}`,
      "",
    ].join("\n");
    await writeFile(patchPath, patchYaml, "utf8");
    args.push("--patch", patchPath);
  }
  args.push("--json", "-");

  const fullPrompt = `${system}\n\n---\n\n${prompt}`;

  try {
    return await new Promise<ChatResult>((resolve, reject) => {
      signal?.throwIfAborted();
      const child = spawn(launch.command, args, { cwd: cwd || dshDir, env, windowsHide: true, detached:process.platform!=="win32" });
      const terminate=()=>{if(process.platform==="win32"&&child.pid)execFile("taskkill",["/pid",String(child.pid),"/T","/F"],{windowsHide:true});else if(child.pid){try{process.kill(-child.pid,"SIGKILL");}catch{child.kill("SIGKILL");}}};
      signal?.addEventListener("abort",terminate,{once:true});
      const projection=createDshOutputCollector();
      let projectionError:Error|undefined;
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        terminate();
        reject(new Error("dsh run timed out after 10 minutes."));
      }, 600_000);
      child.stdout.on("data", chunk => { stdout = (stdout+chunk.toString()).slice(-2*1024*1024);try{projection.write(chunk.toString());}catch(error){projectionError=error as Error;terminate();} });
      child.stderr.on("data", chunk => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        signal?.removeEventListener("abort",terminate);
        if(signal?.aborted){reject(new Error("EXECUTION_LEASE_LOST"));return;}
        const answer = stdout.trim();
        // The real cause of a crash usually sits ABOVE the final stderr line (e.g. a
        // Node "Node.js vX" crash footer), so surface the stderr tail — not just the
        // last line — otherwise the diagnostic is useless. Bounded so it stays readable.
        const diag = stderr
          .split(/\r?\n/)
          .map(l => l.trimEnd())
          .filter(l => l.trim())
          .slice(-40)
          .join("\n")
          .slice(-8000);
        if (code !== 0 || !answer) {
          const summary = `dsh exited with code ${code}`;
          reject(new Error(diag ? `${summary}\n\n${diag}` : `${summary}; no committed result was accepted`));
          return;
        }
        if(projectionError){reject(projectionError);return;}
        try{resolve(projection.finish());}catch(error){reject(error);}
      });
      child.stdin.write(fullPrompt);
      child.stdin.end();
    });
  } finally {
    await rm(dshHome, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Order a (linear/branching) workflow graph into the node sequence the executor runs. */
function orderNodes(graph: WorkflowGraph): WorkflowNode[] {
  const nodes = graph.nodes ?? [];
  if (nodes.length === 0) return [];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const nextOf = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const n of nodes) indegree.set(n.id, 0);
  for (const e of graph.edges ?? []) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    nextOf.set(e.from, [...(nextOf.get(e.from) ?? []), e.to]);
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  }
  const start =
    nodes.find(n => n.type === "start") ??
    nodes.find(n => (indegree.get(n.id) ?? 0) === 0) ??
    nodes[0];
  const order: WorkflowNode[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined = start.id;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (node) order.push(node);
    cursor = (nextOf.get(cursor) ?? []).find(id => !seen.has(id));
  }
  // Append any nodes unreachable from start so nothing is silently dropped.
  for (const n of nodes) if (!seen.has(n.id)) order.push(n);
  return order;
}

/**
 * Synthesize a one-node workflow (start → agent → end) for a single-agent task,
 * so "assign an agent" runs through the same executor as a full workflow (budget,
 * workspace, recovery, dsh, BMAD) without requiring a workflow definition.
 */
function singleAgentGraph(agentId: string, role: string, title: string): WorkflowGraph {
  return workflowGraphSchema.parse({
    nodes: [
      { id: "start", name: "Start", type: "start", x: 0, y: 0 },
      { id: "agent", name: title.trim().slice(0, 180) || "Execute", type: "agent", role: role.trim() || "Agent", agentId, runtime: "DeepSeek Harness", outputs: "result", x: 220, y: 0 },
      { id: "end", name: "Complete", type: "end", x: 440, y: 0 },
    ],
    edges: [
      { id: "edge-start-agent", from: "start", to: "agent" },
      { id: "edge-agent-end", from: "agent", to: "end" },
    ],
  });
}

function personaFor(node: WorkflowNode, agentName: string | null): string {
  const role = node.role?.trim() || "Agent";
  const who = agentName ? `You are ${agentName}, the ${role}.` : `You are the ${role} agent.`;
  const lines = [
    who,
    "You are one step in an automated software-delivery workflow on the Paperclip control plane.",
    node.instructions?.trim() ? `Your instructions for this step:\n${node.instructions.trim()}` : "",
    node.outputs?.trim() ? `Deliverables expected from you: ${node.outputs.trim()}` : "",
    "Do the work of your role concretely. Be concise and produce a usable artifact (analysis, plan, code, review, or test cases as fits your role). End with a short handoff note for the next role.",
  ];
  return lines.filter(Boolean).join("\n\n");
}


async function setRunStatus(db: Db, runId: string, status: AgentTaskRunStatus, patch: Partial<typeof agentTaskRuns.$inferInsert> = {}) {
  await db
    .update(agentTaskRuns)
    .set({ status, updatedAt: new Date(), ...patch })
    .where(eq(agentTaskRuns.id, runId));
}

export function agentTaskExecutor(db: Db, deps: AgentTaskExecutorDeps = {}) {
  const issues_ = issueService(db);
  const tasks_ = agentTaskService(db);
  const recoveryTimers=new Set<ReturnType<typeof setTimeout>>();
  let recoveryStopped=false;

  /**
   * Feature (1): cross-task context. Gather the outputs of the latest COMPLETED run
   * of every task this one depends on, so a downstream task actually receives what
   * its upstream tasks produced (dependency ordering alone only sequences them).
   * Bounded per dependency and in count; best-effort (never throws).
   */
  async function buildUpstreamContext(
    companyId: string,
    task: { dependsOnTaskIds?: string[] | null },
  ): Promise<string> {
    const deps = (task.dependsOnTaskIds ?? []).slice(0, 8);
    if (deps.length === 0) return "";
    const depTasks = await db
      .select({ id: agentTasks.id, title: agentTasks.title })
      .from(agentTasks)
      .where(and(eq(agentTasks.companyId, companyId), inArray(agentTasks.id, deps)));
    const titleById = new Map(depTasks.map(d => [d.id, d.title]));
    const blocks: string[] = [];
    for (const depId of deps) {
      const [run] = await db
        .select({ id: agentTaskRuns.id })
        .from(agentTaskRuns)
        .where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.taskId, depId), eq(agentTaskRuns.status, "completed")))
        .orderBy(desc(agentTaskRuns.createdAt))
        .limit(1);
      if (!run) continue;
      const stepRows = await db
        .select({ role: agentTaskRunSteps.role, nodeName: agentTaskRunSteps.nodeName, output: agentTaskRunSteps.output })
        .from(agentTaskRunSteps)
        .where(eq(agentTaskRunSteps.runId, run.id))
        .orderBy(asc(agentTaskRunSteps.stepOrder));
      const text = stepRows
        .filter(s => s.output?.trim())
        .map(s => `#### ${s.role || s.nodeName}\n${s.output!.trim()}`)
        .join("\n\n");
      if (!text.trim()) continue;
      blocks.push(`## Upstream task "${titleById.get(depId) ?? depId}"\n${text.slice(0, 6000)}`);
    }
    if (blocks.length === 0) return "";
    return `Results from the tasks this one depends on (already completed — build on them, do not redo their work):\n\n${blocks.join("\n\n---\n\n")}`;
  }

  /**
   * Feature (4): Second-Brain retrieval. Query the company's knowledge base with the
   * task's objective and inject the top hits so agents work with project knowledge,
   * not just the bare spec. Short timeout + fail-silent so an absent rag-service is a no-op.
   */
  async function buildKnowledgeContext(
    companyId: string,
    task: { title: string; spec?: Record<string, unknown> | null },
  ): Promise<string> {
    if (!ragEnabled()) return "";
    const s = (task.spec ?? {}) as Record<string, string | undefined>;
    const query = [task.title, s.objective, s.scope].filter(Boolean).join(" — ").slice(0, 1000);
    if (!query.trim()) return "";
    let hits: SearchHit[] = [];
    try {
      hits = await knowledgeService(db).search(companyId, query, 5, undefined, 8000);
    } catch {
      return "";
    }
    if (hits.length === 0) return "";
    const lines = hits.map(h => {
      const label = h.title || h.heading || h.source || "knowledge";
      const body = (h.snippet || h.text || "").replace(/\s+/g, " ").trim().slice(0, 600);
      return `- [${label}] ${body}`;
    });
    return `Relevant knowledge retrieved from the company's Second Brain (use where applicable; it may be incomplete):\n${lines.join("\n")}`;
  }

  /**
   * Feature (3): feedback loop. If a PRIOR run of this task failed a verification
   * gate, carry that verdict's feedback into this run so the agents fix what the
   * reviewer flagged. Uses the most recent prior run that has a failing verdict.
   */
  async function buildFeedbackContext(companyId: string, taskId: string, currentRunId: string): Promise<string> {
    const priorRuns = await db
      .select({ id: agentTaskRuns.id })
      .from(agentTaskRuns)
      .where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.taskId, taskId)))
      .orderBy(desc(agentTaskRuns.createdAt))
      .limit(5);
    for (const r of priorRuns) {
      if (r.id === currentRunId) continue;
      const vSteps = await db
        .select({ verification: agentTaskRunSteps.verification })
        .from(agentTaskRunSteps)
        .where(eq(agentTaskRunSteps.runId, r.id))
        .orderBy(desc(agentTaskRunSteps.stepOrder));
      const failed = vSteps.map(x => x.verification).find((v): v is StepVerification => !!v && v.pass === false);
      if (failed) {
        const issues = failed.issues?.length ? `\nOutstanding issues:\n${failed.issues.map(i => `- ${i}`).join("\n")}` : "";
        return `A previous attempt at this task was reviewed and did NOT pass verification. Address this feedback in full on this attempt:\n${failed.feedback}${issues}`;
      }
      // Stop at the newest prior run that had any verdict at all — older passes are moot.
      if (vSteps.some(x => x.verification)) break;
    }
    return "";
  }

  /**
   * Parse a step's output for a `paperclip:tasks` block and record the proposals on
   * the step. Creates NOTHING — the tasks are created only when a human approves the
   * run (see `approve`). Never throws: a malformed block or bad item is skipped so
   * task execution stays healthy.
   */
  async function proposeTasksFromStep(args: { stepId: string; output: string }): Promise<void> {
    const match = SPAWN_TASKS_FENCE.exec(args.output);
    if (!match) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1].trim());
    } catch {
      return;
    }
    if (!Array.isArray(parsed)) return;

    const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 4000) : "");
    const proposals: ProposedAgentTask[] = [];
    const usedKeys = new Set<string>();
    for (const [index, raw] of parsed.slice(0, MAX_SPAWNED_TASKS_PER_STEP).entries()) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title) continue;
      const priority: AgentTaskPriority =
        typeof item.priority === "string" &&
        (AGENT_TASK_PRIORITIES as readonly string[]).includes(item.priority)
          ? (item.priority as AgentTaskPriority)
          : "medium";
      // Normalise the key (fall back to a positional slug) and keep it unique.
      let key = typeof item.key === "string" ? item.key.trim().toLowerCase().slice(0, 80) : "";
      if (!key || usedKeys.has(key)) key = `task-${index + 1}`;
      usedKeys.add(key);
      const dependsOn = Array.isArray(item.dependsOn)
        ? item.dependsOn
            .filter((d): d is string => typeof d === "string")
            .map(d => d.trim().toLowerCase())
            .filter(Boolean)
            .slice(0, MAX_SPAWNED_TASKS_PER_STEP)
        : [];
      proposals.push({
        title: title.slice(0, 300),
        priority,
        objective: str(item.objective),
        scope: str(item.scope),
        exclude: str(item.exclude),
        expect: str(item.expect),
        criteria: str(item.criteria),
        key,
        dependsOn,
      });
    }
    // Drop dependency keys that don't resolve to a sibling, so nothing stays blocked forever.
    const known = new Set(proposals.map(p => p.key));
    for (const proposal of proposals) {
      proposal.dependsOn = proposal.dependsOn.filter(d => known.has(d) && d !== proposal.key);
    }
    if (proposals.length > 0) {
      await db
        .update(agentTaskRunSteps)
        .set({ proposedTasks: proposals })
        .where(eq(agentTaskRunSteps.id, args.stepId));
    }
  }

  /**
   * Parse a step's output for `paperclip:questions` (blocking) and
   * `paperclip:assumptions` (minor-gap) blocks. Returns null when neither is
   * present. Never throws — a malformed block is treated as absent.
   */
  function parseClarifications(output: string): { questions: string[]; assumptions: string[] } | null {
    const arr = (fence: RegExp): string[] => {
      const match = fence.exec(output);
      if (!match) return [];
      try {
        const parsed = JSON.parse(match[1].trim());
        return Array.isArray(parsed)
          ? parsed.filter((v): v is string => typeof v === "string").map(v => v.slice(0, 1000)).slice(0, 50)
          : [];
      } catch {
        return [];
      }
    };
    const questions = arr(QUESTIONS_FENCE);
    const assumptions = arr(ASSUMPTIONS_FENCE);
    if (questions.length === 0 && assumptions.length === 0) return null;
    return { questions, assumptions };
  }

  /**
   * Turn one step's approved proposals into real agent tasks, in the parent task's
   * project. Created as status `ready` (reviewed, runnable) and stamped with the
   * originating run. Returns the created {id,title} to link on the step.
   */
  async function createTasksFromProposals(args: {
    companyId: string;
    actor: AuthorizationActor;
    parentType: string;
    parentProjectId: string | null;
    parentRepo?:string|null;
    parentBranch?:string|null;
    runId: string;
    proposals: ProposedAgentTask[];
    workflowDefinitionId?: string;
    transactionDb?: Db;
  }): Promise<{ id: string; title: string }[]> {
    const store = args.transactionDb ?? db;
    const taskStore = agentTaskService(store);
    const proposals = args.proposals.slice(0, MAX_SPAWNED_TASKS_PER_STEP);
    const workflows = await store.select().from(workflowDefinitions).where(eq(workflowDefinitions.companyId,args.companyId));
    for(const proposal of proposals) {
      const workflowId=proposal.workflowDefinitionId || args.workflowDefinitionId;
      const workflow=workflows.find(w=>w.id===workflowId);
      if(!workflow || workflow.status==="archived") throw badRequest("Select a valid execution workflow for all proposed tasks before approving");
      if(!(workflow.graph as WorkflowGraph).nodes.some(n=>n.type==="agent"||n.type==="command")) throw badRequest("Child workflow has no executable steps");
    }
    const keys=new Set(proposals.map(p=>p.key));
    const visiting=new Set<string>(), visited=new Set<string>();
    const visit=(key:string)=>{if(visiting.has(key)) throw badRequest("Proposed task dependencies contain a cycle");if(visited.has(key))return;visiting.add(key);for(const dep of proposals.find(p=>p.key===key)?.dependsOn??[]){if(!keys.has(dep))throw badRequest("Unknown proposed task dependency");visit(dep);}visiting.delete(key);visited.add(key);};
    proposals.forEach(p=>visit(p.key));
    // Pass 1: create every task first so dependency keys can resolve to real ids.
    const created: { id: string; title: string }[] = [];
    const keyToId = new Map<string, string>();
    const byId = new Map<string, ProposedAgentTask>();
    for (const proposal of proposals) {
      const input: CreateAgentTaskInput = {
        title: proposal.title.slice(0, 300),
        type: args.parentType,
        workflowDefinitionId: proposal.workflowDefinitionId || args.workflowDefinitionId,
        priority: proposal.priority,
        projectId: args.parentProjectId ?? undefined,
        repo: args.parentRepo ?? undefined,
        branch: args.parentBranch ?? undefined,
        spec: {
          ...emptyAgentTaskSpec(),
          objective: proposal.objective,
          scope: proposal.scope,
          exclude: proposal.exclude,
          expect: proposal.expect,
          criteria: proposal.criteria,
        },
      };
      {
        const task = await taskStore.create(args.companyId, args.actor, input);
        keyToId.set(proposal.key, task.id);
        byId.set(task.id, proposal);
        created.push({ id: task.id, title: task.title });
      }
    }
    // Pass 2: wire dependencies (keys → created ids) and set each task's start state.
    // A task with unmet dependencies starts `blocked`; otherwise `ready` (runnable).
    for (const { id } of created) {
      const proposal = byId.get(id)!;
      const depIds = (proposal.dependsOn ?? [])
        .map(key => keyToId.get(key))
        .filter((v): v is string => !!v && v !== id);
      await store
        .update(agentTasks)
        .set({
          status: depIds.length > 0 ? "blocked" : "ready",
          dependsOnTaskIds: depIds.length > 0 ? depIds : null,
          spawnedByRunId: args.runId,
          updatedAt: new Date(),
        })
        .where(eq(agentTasks.id, id));
    }
    return created;
  }

  /**
   * The company-scoped deepseek_harness agent that engine-mode steps are assigned
   * to. Reuses the oldest existing one that is still assignable+invokable; if the
   * only ones are terminated/paused/pending (e.g. a prior runner was terminated),
   * it creates a fresh runner rather than reusing an unassignable agent (which
   * issue.create would reject). Direct insert (not the governed agent-create flow)
   * because this is an internal runner, not an operator agent.
   */
  async function ensureEngineAgent(companyId: string): Promise<string> {
    const existing = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.companyId, companyId),
          eq(agents.adapterType, ENGINE_AGENT_ADAPTER_TYPE),
          inArray(agents.status, ENGINE_AGENT_REUSABLE_STATUSES),
        ),
      )
      .orderBy(asc(agents.createdAt))
      .limit(1);
    if (existing[0]) return existing[0].id;

    const model = process.env.PAPERCLIP_DSH_MODEL?.trim() || "claude-sonnet-4.5";
    const [created] = await db
      .insert(agents)
      .values({
        companyId,
        name: ENGINE_AGENT_NAME,
        role: "engineer",
        // idle + ready + no manager → assignable and invokable (agent-eligibility).
        status: "idle",
        adapterType: ENGINE_AGENT_ADAPTER_TYPE,
        // Gateway coordinates come from env/.env in the adapter itself; model is the
        // one knob the executor pins so every runner uses a known-good kiro model.
        adapterConfig: { model },
      })
      .returning({ id: agents.id });
    return created.id;
  }

  /** Read the latest heartbeat run for an engine-created issue (newest first). */
  async function latestIssueRun(companyId: string, issueId: string) {
    const [row] = await db
      .select({
        id: heartbeatRuns.id,
        status: heartbeatRuns.status,
        error: heartbeatRuns.error,
        stdoutExcerpt: heartbeatRuns.stdoutExcerpt,
        resultJson: heartbeatRuns.resultJson,
      })
      .from(heartbeatRuns)
      .where(and(eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.issueId, issueId)))
      .orderBy(desc(heartbeatRuns.createdAt))
      .limit(1);
    return row ?? null;
  }

  /**
   * Run one agent step through the core issue engine: create a real issue assigned
   * to the runner agent (todo, so the engine picks it up), wake the assignee, then
   * poll that issue's run until it settles and return its output. Returns the
   * created issue id so the caller can link it on the step.
   */
  async function runViaEngine(input: {
    companyId: string;
    title: string;
    description: string;
    createdByUserId: string | null;
    createdByAgentId: string | null;
    onIssueCreated?: (issueId: string) => Promise<void>;
    existingIssueId?: string | null;
    projectId?: string | null;
    agentId?: string | null;
    cwd: string;
    signal?:AbortSignal;
  }): Promise<{ issueId: string; result: ChatResult }> {
    if (!deps.heartbeat) {
      throw new Error(
        "Agent-task engine mode is on (PAPERCLIP_AGENT_TASK_ENGINE) but no heartbeat is wired into the executor.",
      );
    }
    const assigneeAgentId = input.agentId || await ensureEngineAgent(input.companyId);
    const issue = input.existingIssueId ? await issues_.getById(input.existingIssueId) : await issues_.create(input.companyId, {
      title: input.title.slice(0, 200),
      projectId: input.projectId ?? null,
      assigneeAdapterOverrides: { adapterConfig: { cwd: input.cwd }, useProjectWorkspace: false },
      description: input.description,
      status: "todo",
      assigneeAgentId,
      createdByUserId: input.createdByUserId,
      createdByAgentId: input.createdByAgentId,
      allowDuplicate: true,
    });
    if (!issue || issue.companyId !== input.companyId) throw notFound("Execution issue not found");
    await input.onIssueCreated?.(issue.id);

    // Wake the assignee → heartbeat → deepseek_harness adapter → dsh → kiro gateway.
    await queueIssueAssignmentWakeup({
      heartbeat: deps.heartbeat,
      issue: { id: issue.id, assigneeAgentId, status: issue.status },
      reason: "agent_task_step",
      mutation: "create",
      contextSource: "agent_task.engine_step",
      requestedByActorType: input.createdByAgentId ? "agent" : "user",
      requestedByActorId: input.createdByAgentId ?? input.createdByUserId,
    });

    // Poll the issue's run until it reaches a terminal state.
    const deadline = Date.now() + 15 * 60_000;
    const pollMs = 5_000;
    for (;;) {
      input.signal?.throwIfAborted();
      await sleep(pollMs);
      const run = await latestIssueRun(input.companyId, issue.id);
      if (run && HEARTBEAT_RUN_TERMINAL_STATUSES.has(run.status)) {
        const stdout =
          run.stdoutExcerpt?.trim() ||
          (typeof run.resultJson?.stdout === "string" ? run.resultJson.stdout.trim() : "");
        if (run.status !== "succeeded") {
          throw new Error(
            run.error?.trim() || stdout || `Engine run ended with status "${run.status}".`,
          );
        }
        const observed=await db.select({type:heartbeatRunEvents.eventType,message:heartbeatRunEvents.message,at:heartbeatRunEvents.createdAt}).from(heartbeatRunEvents).where(and(eq(heartbeatRunEvents.companyId,input.companyId),eq(heartbeatRunEvents.runId,run.id))).orderBy(asc(heartbeatRunEvents.seq)).limit(250);
        let projected:Partial<ChatResult>={};
        if(stdout.trimStart().startsWith("{")) {try{const collector=createDshOutputCollector();collector.write(stdout);projected=collector.finish();}catch{/* Plain-text runtimes retain their actual stdout. */}}
        return { issueId: issue.id, result: { content: stdout, ...projected, runtimeEvents: observed.map(event=>({type:event.type,message:event.message||event.type,at:event.at.toISOString()})) } };
      }
      if (Date.now() > deadline) {
        throw new Error("Engine run did not finish within 15 minutes.");
      }
    }
  }

  async function loadTask(companyId: string, taskId: string) {
    return agentTaskService(db).read(companyId, taskId);
  }

  /** Provider protocols stay here; graph/checkpoint/workspace ownership is in runtime. */
  async function execute(companyId: string, runId: string) {
    const [run] = await db.select().from(agentTaskRuns).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.companyId,companyId)));
    if (!run) return;
    const task = await loadTask(companyId,run.taskId);
    const frozen = run.execution?.task;
    const brief = [run.execution?.workspaceContext?.manifest.instructions ?? "", taskBrief(frozen ?? task as unknown as {title:string;type:string;spec:Record<string,unknown>}), profileExecutionBrief(run.execution?.workspaceProfile)].filter(Boolean).join("\n\n");
    return executeAgentTaskRun(db,companyId,runId,{
      checkpointUrl: deps.checkpointUrl, storage: deps.storage,
      checkAdmission: async node => {
        const context=run.execution?.workspaceContext;
        if(context && frozen?.projectId) {
          if(run.execution?.admissionMode==="local_trusted"&&!deps.localTrusted)throw forbidden("WORKSPACE_AUTHORIZATION_REVOKED: local-board execution cannot resume in authenticated mode");
          const requester: AuthorizationActor=run.execution?.admissionMode==="local_trusted"&&deps.localTrusted?{type:"board",userId:run.createdByUserId??undefined,source:"local_implicit"}:run.createdByUserId?{type:"board",userId:run.createdByUserId,source:"session"}:{type:"none",source:"none"};
          await assertWorkspaceLiveAccess(db,companyId,frozen.projectId,requester,context.manifest.versionId,context.authEpoch);
        }
        const block=await budgetService(db).getInvocationBlock(companyId,node?.agentId??null,{projectId:frozen?.projectId??task.projectId});if(block)throw badRequest(block.reason);},
      context: async () => (await Promise.all([
        buildUpstreamContext(companyId,task),buildKnowledgeContext(companyId,task as unknown as {title:string;spec:Record<string,unknown>}),buildFeedbackContext(companyId,task.id,runId),
      ])).filter(Boolean).join("\n\n---\n\n"),
      invoke: async (node,prior,cwd,step,leaseSignal) => {
        const signal=AbortSignal.any([leaseSignal,AbortSignal.timeout(Math.min(node.timeout||10,120)*60_000)]);
        const system = personaFor(node,step.agentName);
        const extra=node.type === "verification" ? VERIFY_PROTOCOL_PROMPT : node.type === "condition"
          ? `Reply with exactly one outgoing label: ${run.execution!.graph.edges.filter(e=>e.from===node.id).map(e=>e.label).join(" | ")}`
          : node.type === "debate"
          ? "This step is a structured debate between two roles; the final consolidated decision is your handoff to the next step."
          : `${CLARIFICATION_PROTOCOL_PROMPT}\n${SPAWN_PROTOCOL_PROMPT}`;
        const prompt = `${brief}\n\nWorking directory: ${cwd || "No file workspace; text-only runtime"}\n\nWork so far:\n${prior.join("\n\n---\n\n")}\n\n${extra}`;
        await db.update(agentTaskRunSteps).set({prompt}).where(and(eq(agentTaskRunSteps.id,step.id),eq(agentTaskRunSteps.companyId,companyId)));
        if(node.type === "debate") {
          const cfg=debateConfig(node);if(!cfg) throw new Error("DEBATE_NOT_CONFIGURED: set the node's opponent role");
          const model=node.model||step.model||providerConfig().defaultModel;
          const debate=await orchestrateDebate({topic:prompt,primaryRole:node.role?.trim()||"Proponent",opponentRole:cfg.opponentRole,rounds:cfg.rounds,
            speak:async({role,instruction})=>(await callModel(isDshRuntime(node.runtime),model,`You are the ${role} in a structured design debate on the Paperclip control plane. Argue your position honestly and change your mind when the other side is right.`,instruction,cwd,signal,run.createdByUserId)).content,
          });
          return {content:debate.output,prompt};
        }
        const result = engineEnabled() && node.type === "agent" ? (await runViaEngine({companyId,title:`${node.role||node.name} — ${task.title}`,description:`${system}\n\n${prompt}`,createdByUserId:run.createdByUserId,createdByAgentId:run.createdByAgentId,existingIssueId:step.issueId,projectId:frozen?.projectId ?? task.projectId,agentId:node.agentId,cwd,signal,
          onIssueCreated: async issueId => { await db.update(agentTaskRunSteps).set({issueId}).where(eq(agentTaskRunSteps.id,step.id)); },
        })).result : await callModel(isDshRuntime(node.runtime),node.model||step.model||providerConfig().defaultModel,system,prompt,cwd,signal,run.createdByUserId);
        return {...result,prompt};
      },
      parseQuestions:parseClarifications,parseVerification,
      propose:(stepId,output)=>proposeTasksFromStep({stepId,output}),
      unblock:taskId=>tasks_.unblockDependents(companyId,taskId),
    });
  }

  return {
    async start(companyId: string, actor: AuthorizationActor, taskId: string, input: StartAgentTaskRunInput) {
      const task = await loadTask(companyId, taskId);
      const requestHash=canonicalWorkspaceHash({taskId,input});
      const requester=input.idempotencyKey?workspaceActorKey(actor):null;
      const findRequest=async(connection:Db)=>input.idempotencyKey&&requester?(await connection.select().from(projectWorkspaceExecutionRequests).where(and(eq(projectWorkspaceExecutionRequests.companyId,companyId),eq(projectWorkspaceExecutionRequests.requester,requester),eq(projectWorkspaceExecutionRequests.idempotencyKey,input.idempotencyKey))))[0]:null;
      const replay=await findRequest(db);
      if(replay) {
        if(replay.requestHash!==requestHash)throw conflict("IDEMPOTENCY_CONFLICT: this key was used with another request");
        return this.get(companyId,replay.runId);
      }
      const budgetBlock=await budgetService(db).getInvocationBlock(companyId,null,{projectId:task.projectId});
      if(budgetBlock)throw badRequest(budgetBlock.reason);
      // Dependency ordering: refuse to run while any declared dependency is unfinished.
      // Checks real dependency completion (not the "blocked" status, which a failed run
      // also sets — a failed task with no deps must still be re-runnable).
      const dependencyIds = task.dependsOnTaskIds ?? [];
      if (dependencyIds.length > 0) {
        const depRows = await db
          .select({ id: agentTasks.id, status: agentTasks.status })
          .from(agentTasks)
          .where(and(eq(agentTasks.companyId, companyId), inArray(agentTasks.id, dependencyIds)));
        const unmet = dependencyIds.filter(depId => depRows.find(row => row.id === depId)?.status !== "completed");
        if (unmet.length > 0) {
          throw badRequest("Task is blocked by unfinished dependencies — complete those tasks first.");
        }
      }
      const checkpoint = await taskCheckpointer(deps.checkpointUrl);
      let graph: WorkflowGraph;
      if (task.workflowDefinitionId) {
        const [workflow] = await db
          .select()
          .from(workflowDefinitions)
          .where(and(eq(workflowDefinitions.id, task.workflowDefinitionId), eq(workflowDefinitions.companyId, companyId)));
        if (!workflow) throw badRequest("Workflow not found in this company");
        graph = await expandSubflows(workflow.graph as WorkflowGraph, async workflowId => {
          const [child] = await db.select().from(workflowDefinitions).where(and(eq(workflowDefinitions.id,workflowId),eq(workflowDefinitions.companyId,companyId)));
          if(!child) throw badRequest("Subflow not found in this company");
          return child.graph as WorkflowGraph;
        });
      } else if (task.assigneeAgentId) {
        // Single-agent task: run a synthesized one-node graph through the same executor.
        const [agent] = await db
          .select({ id: agents.id, role: agents.role, name: agents.name })
          .from(agents)
          .where(and(eq(agents.id, task.assigneeAgentId), eq(agents.companyId, companyId)));
        if (!agent) throw badRequest("Assigned agent not found in this company");
        graph = singleAgentGraph(agent.id, agent.role ?? "", task.title);
      } else {
        throw badRequest("Task has no workflow or assigned agent — bind a workflow or assign an agent before running it.");
      }
      const ordered = orderNodes(graph);
      if (ordered.filter(n => ["agent","command","integration"].includes(n.type)).length === 0) {
        throw badRequest("Workflow has no agent steps to run.");
      }

      // Resolve bound agent names up front (company-scoped).
      const agentIds = [...new Set(ordered.map(n => n.agentId).filter((v): v is string => !!v))];
      const agentRows = agentIds.length
        ? await db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.companyId, companyId))
        : [];
      const agentName = new Map(agentRows.map(a => [a.id, a.name]));
      if(agentIds.some(id=>!agentName.has(id)))throw badRequest("A bound agent is not available in this company");

      // Resolve filesystem/context before taking the task lock. No external I/O in admission transactions.
      const profileExecution = await resolveProfileExecution(db, companyId, actor, task.projectId, input);
      if (!profileExecution && task.projectId) {
        const primary = await db.select({config: projectWorkspaceProfileVersions.config}).from(projectWorkspaceProfiles)
          .innerJoin(projectWorkspaceProfileVersions, and(eq(projectWorkspaceProfileVersions.profileId, projectWorkspaceProfiles.id),eq(projectWorkspaceProfileVersions.version, projectWorkspaceProfiles.currentPublishedVersion)))
          .where(and(eq(projectWorkspaceProfiles.companyId,companyId),eq(projectWorkspaceProfiles.projectId,task.projectId),eq(projectWorkspaceProfiles.isPrimary,true)));
        if(primary[0]?.config.hub) throw badRequest("CONTEXT_PREVIEW_REQUIRED: select the published workspace profile and confirm its effective context");
      }
      const workspaceContext = profileExecution?.profile.config.hub && task.projectId
        ? await admitWorkspaceContext(db, companyId, task.projectId, actor, {
            previewId: input.contextPreviewId ?? "", hash: input.contextPreviewHash ?? "", taskId,
            versionId: profileExecution.profile.versionId, repositoryWorkspaceId: profileExecution.source.id,
          }) : null;
      if(workspaceContext?.manifest.workflowHash && workspaceContext.manifest.workflowHash!==canonicalWorkspaceHash(graph))throw conflict("CONTEXT_CHANGED: workflow or subflow changed after preview");
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        if(input.idempotencyKey&&requester) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${companyId+":"+requester+":"+input.idempotencyKey},0))`);
          const prior=await findRequest(tx);
          if(prior) {
            if(prior.requestHash!==requestHash)throw conflict("IDEMPOTENCY_CONFLICT: this key was used with another request");
            const [run]=await tx.select().from(agentTaskRuns).where(and(eq(agentTaskRuns.id,prior.runId),eq(agentTaskRuns.companyId,companyId)));
            if(!run)throw notFound("Recorded execution not found");
            return {run,publication:null};
          }
        }
        // The task row is the admission lock shared by all schedulers/workers.
        const [lockedTask] = await tx.select().from(agentTasks)
          .where(and(eq(agentTasks.id,taskId),eq(agentTasks.companyId,companyId))).for("update");
        if(!lockedTask) throw notFound("Task not found");
        if(canonicalWorkspaceHash({title:lockedTask.title,type:lockedTask.type,spec:lockedTask.spec,repo:lockedTask.repo,branch:lockedTask.branch,projectId:lockedTask.projectId,workflowDefinitionId:lockedTask.workflowDefinitionId,dependsOnTaskIds:lockedTask.dependsOnTaskIds}) !== canonicalWorkspaceHash({title:task.title,type:task.type,spec:task.spec,repo:task.repo,branch:task.branch,projectId:task.projectId,workflowDefinitionId:task.workflowDefinitionId,dependsOnTaskIds:task.dependsOnTaskIds})) throw badRequest("TASK_CHANGED: reload the task before starting");
        if(workspaceContext && task.projectId) {
          const [security] = await tx.select().from(projectWorkspaceSecurity).where(and(eq(projectWorkspaceSecurity.companyId,companyId),eq(projectWorkspaceSecurity.projectId,task.projectId))).for("update");
          if(!security || security.authEpoch!==workspaceContext.authEpoch || security.revokedVersionIds.includes(workspaceContext.manifest.versionId)) throw badRequest("CONTEXT_CHANGED: authorization changed during admission");
        }
        const [activeRun] = await tx.select({id:agentTaskRuns.id}).from(agentTaskRuns)
          .where(and(eq(agentTaskRuns.taskId,taskId),eq(agentTaskRuns.companyId,companyId),inArray(agentTaskRuns.status,["queued","running","needs_review"]))).limit(1);
        if(activeRun) throw badRequest("Task already has an active execution. Resolve or reject it before starting another run.");
        const frozenTask = {
          title: task.title, type: task.type, spec: task.spec as unknown as Record<string, unknown>,
          projectId: task.projectId, branch: task.branch,
          repo: profileExecution ? profileExecution.source.repoUrl ?? profileExecution.source.cwd : task.repo,
          ...(profileExecution ? { workspaceSource: profileExecution.source } : {}),
        };
        const [run] = await tx
          .insert(agentTaskRuns)
          .values({
            companyId,
            taskId,
            workflowDefinitionId: task.workflowDefinitionId,
            status: "queued",
            execution: {version:1, graph, task:frozenTask,taskScopeHash:agentTaskScopeHash(task),...(workspaceContext ? {workspaceContext,admissionMode:actor.source==="local_implicit"?"local_trusted" as const:"authenticated" as const} : {}),...(profileExecution ? {workspaceProfile:profileExecution.profile} : {}),checkpoint:{mode:checkpoint.mode,durable:checkpoint.mode==="postgres"},events:[]},
            model: input.model ?? providerConfig().defaultModel,
            createdByUserId: actor.type === "board" ? actor.userId ?? null : null,
            createdByAgentId: actor.type === "agent" ? actor.agentId ?? null : null,
          })
          .returning();
        await tx.insert(agentTaskRunSteps).values(
          ordered.map((node, index) => ({
            companyId,
            runId: run.id,
            nodeId: node.id,
            nodeName: node.name,
            nodeType: node.type,
            role: node.role || null,
            agentId: node.agentId ?? null,
            agentName: node.agentId ? agentName.get(node.agentId) ?? null : null,
            model: node.model || input.model || providerConfig().defaultModel,
            status: "pending" as const,
            stepOrder: index,
          })),
        );
        const { publication } = await persistActivity(tx, {
          companyId,
          ...(actor.type === "none" ? {actorType:"system" as const,actorId:"agent_task_scheduler"} : actor.type === "agent"
            ? { actorType: "agent" as const, actorId: actor.agentId!, agentId: actor.agentId! }
            : { actorType: "user" as const, actorId: actor.userId ?? "board" }),
          runId: actor.runId ?? null,
          action: "agent_task.run_started",
          entityType: "agent_task",
          entityId: taskId,
          details: { runId: run.id, workflowDefinitionId: task.workflowDefinitionId, ...(profileExecution ? { workspaceProfileVersionId: profileExecution.profile.versionId, workspaceProfileSha256: profileExecution.profile.sha256, repositoryWorkspaceId: profileExecution.source.id } : {}) },
        });
        if(input.idempotencyKey&&requester&&task.projectId) await tx.insert(projectWorkspaceExecutionRequests).values({companyId,projectId:task.projectId,taskId,runId:run.id,requester,idempotencyKey:input.idempotencyKey,requestHash});
        return { run, publication };
      });
      if(result.publication) publishActivity(result.publication);

      // Fire-and-forget: run executes in the background, steps stream into the DB.
      void execute(companyId, result.run.id).catch(async error => {
        const message = error instanceof Error ? error.message : String(error);
        await setRunStatus(db, result.run.id, "failed", { finishedAt: new Date(), error: message.slice(0, 8000) }).catch(() => {});
      });

      return result.run;
    },

    /**
     * Resume runs left mid-flight by a crash/restart (status queued/running). With
     * the durable Postgres checkpointer each re-invoke continues from the run's
     * last completed node instead of starting over; without it the run restarts.
     * Fire-and-forget per run. Call once at startup. Returns how many were kicked off.
     */
    async resumeInterruptedRuns(canRun?: () => boolean): Promise<number> {
      if (canRun && !canRun()) return 0;
      recoveryStopped=false;
      const rows=await db.select({id:agentTaskRuns.id,companyId:agentTaskRuns.companyId}).from(agentTaskRuns).where(inArray(agentTaskRuns.status,["queued","running"]));
      for(const row of rows) {
        const probe=async()=>{
          if(recoveryStopped || (canRun&&!canRun()))return;
          const [run]=await db.select({status:agentTaskRuns.status,waitMs:sql<number>`greatest(0, extract(epoch from (${agentTaskRuns.leaseExpiresAt} - now())) * 1000)`}).from(agentTaskRuns).where(and(eq(agentTaskRuns.id,row.id),eq(agentTaskRuns.companyId,row.companyId)));
          if(!run || !["queued","running"].includes(run.status))return;
          const waitMs=Number(run.waitMs)||0;
          if(waitMs<=0) {
            await execute(row.companyId,row.id);
            if(recoveryStopped)return;
          }
          const timer=setTimeout(()=>{recoveryTimers.delete(timer);void probe().catch(()=>undefined);},Math.max(1000,Math.min(waitMs,60_000))+100);
          recoveryTimers.add(timer);timer.unref?.();
        };
        void probe().catch(()=>undefined);
      }
      return rows.length;
    },
    stopRecovery() {recoveryStopped=true;for(const timer of recoveryTimers)clearTimeout(timer);recoveryTimers.clear();},

    async list(companyId: string, taskId: string, options: { limit: number; offset: number }) {
      return db
        .select()
        .from(agentTaskRuns)
        .where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.taskId, taskId)))
        .orderBy(desc(agentTaskRuns.createdAt))
        .limit(options.limit)
        .offset(options.offset);
    },

    async get(companyId: string, runId: string) {
      const [run] = await db
        .select()
        .from(agentTaskRuns)
        .where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.id, runId)));
      if (!run) throw notFound("Run not found");
      const steps = await db
        .select()
        .from(agentTaskRunSteps)
        .where(eq(agentTaskRunSteps.runId, runId))
        .orderBy(asc(agentTaskRunSteps.stepOrder));
      return { ...run, ...(run.execution?.workspaceContext?{evidenceHash:workspaceEvidenceHash(run,steps)}:{}), steps: steps.map(({usage,...step})=>({...step,promptTokens:usage?.promptTokens??null,completionTokens:usage?.completionTokens??null})) };
    },

    /**
     * Human approval of a run's proposed tasks: creates the real agent tasks from
     * every step's proposals (status `ready`), links them on the step, and resumes
     * the same run from its persisted human gate. This is the governed gate — agents only ever propose;
     * tasks reach the board when a human approves here.
     */
    async approve(companyId: string, actor: AuthorizationActor, runId: string, input: {workflowDefinitionId?:string} = {}) {
      if(actor.type !== "board") throw badRequest("Human approval required");
      const result=await db.transaction(async transaction=>{
        const tx=transaction as unknown as Db;
        const [run]=await tx.select().from(agentTaskRuns).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.companyId,companyId))).for("update");
        if(!run) throw notFound("Run not found");
        if(!["needs_review","completed"].includes(run.status)) throw badRequest("This run is not awaiting approval");
        const steps=await tx.select().from(agentTaskRunSteps).where(eq(agentTaskRunSteps.runId,runId)).orderBy(asc(agentTaskRunSteps.stepOrder));
        if(steps.some(step=>step.verification?.pass===false)||run.error) throw badRequest("Failed verification cannot be approved; correct the task and run verification again");
        if(steps.some(step=>!!persistedGateFailure(step)))throw badRequest("Failed command cannot be approved; correct the work and run the check again");
        const waiting=steps.filter(step=>step.status==="waiting"&&["approval","command"].includes(step.evidence?.review?.kind||""));
        const pending=steps.filter(step=>!step.spawnedTasks&&step.proposedTasks?.length);
        if(!waiting.length&&!pending.length) throw badRequest("No pending human approval");
        const task=await agentTaskService(tx).read(companyId,run.taskId);
        let tasksCreated=0;
        for(const step of pending){
          const created=await createTasksFromProposals({companyId,actor,parentType:task.type,parentProjectId:run.execution?.task.projectId??task.projectId,parentRepo:run.execution?.task.repo??task.repo,parentBranch:run.execution?.task.branch??task.branch,runId,proposals:step.proposedTasks as ProposedAgentTask[],workflowDefinitionId:input.workflowDefinitionId,transactionDb:tx});
          await tx.update(agentTaskRunSteps).set({spawnedTasks:created}).where(eq(agentTaskRunSteps.id,step.id));tasksCreated+=created.length;
        }
        for(const step of waiting) await tx.update(agentTaskRunSteps).set({evidence:{...step.evidence,review:{...step.evidence!.review!,decision:"approved",actorId:actor.userId??"local-board",decidedAt:new Date().toISOString()}}}).where(eq(agentTaskRunSteps.id,step.id));
        if(waiting.length) await tx.update(agentTaskRuns).set({status:"queued",finishedAt:null,updatedAt:new Date()}).where(eq(agentTaskRuns.id,runId));
        const {publication}=await persistActivity(tx,{companyId,actorType:"user",actorId:actor.userId??"board",agentId:null,runId:actor.runId??null,action:"agent_task.run_approved",entityType:"agent_task",entityId:run.taskId,details:{runId,tasksCreated,continued:waiting.length>0}});
        return {publication,continueRun:waiting.length>0};
      });
      publishActivity(result.publication);
      await executionEvent(db,companyId,runId,"approved","Human approved pending work");
      requestAgentTaskScheduling(companyId);
      if(result.continueRun) void execute(companyId,runId);
      return this.get(companyId,runId);
    },

    async resume(companyId:string,actor:AuthorizationActor,runId:string,input:{stepId:string;answers?:string[];confirmRecovery?:boolean}) {
      if(actor.type!=="board") throw badRequest("Human input required");
      const {publication}=await db.transaction(async transaction=>{
        const tx=transaction as unknown as Db;
        const [run]=await tx.select().from(agentTaskRuns).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.companyId,companyId))).for("update");
        if(!run) throw notFound("Run not found");
        if(run.status!=="needs_review") throw badRequest("Run is not waiting for input");
        const [step]=await tx.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.id,input.stepId),eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.companyId,companyId)));
        if(!step||step.status!=="waiting") throw badRequest("Step is not waiting for input");
        const review=step.evidence?.review;
        if(review?.kind==="questions"&&(!input.answers||input.answers.length!==review.questions?.length)) throw badRequest("Answer every blocking question");
        if(review?.kind==="recovery"&&!input.confirmRecovery) throw badRequest("Inspect the workspace and confirm recovery");
        if(!review||!["questions","recovery"].includes(review.kind)) throw badRequest("Use the approval action for this step");
        await tx.update(agentTaskRunSteps).set({evidence:{...step.evidence,review:{...review,answers:input.answers,decision:"approved",actorId:actor.userId??"board",decidedAt:new Date().toISOString()}}}).where(eq(agentTaskRunSteps.id,step.id));
        await tx.update(agentTaskRuns).set({status:"queued",finishedAt:null}).where(eq(agentTaskRuns.id,runId));
        return persistActivity(tx,{companyId,actorType:"user",actorId:actor.userId??"board",agentId:null,runId:actor.runId??null,action:"agent_task.run_resumed",entityType:"agent_task",entityId:run.taskId,details:{runId,stepId:step.id,kind:review.kind}});
      });
      publishActivity(publication);
      await executionEvent(db,companyId,runId,"resumed","Human supplied input or authorized recovery",input.stepId);
      void execute(companyId,runId);
      return this.get(companyId,runId);
    },

    /**
     * Human rejection: discard the run's proposals (create nothing) and settle the
     * run `cancelled`. The proposals stay recorded on the steps as an audit trail.
     */
    async reject(companyId: string, actor: AuthorizationActor, runId: string) {
      if(actor.type!=="board") throw badRequest("Human rejection required");
      const {publication}=await db.transaction(async transaction=>{
        const tx=transaction as unknown as Db;
        const [run]=await tx.select().from(agentTaskRuns).where(and(eq(agentTaskRuns.id,runId),eq(agentTaskRuns.companyId,companyId))).for("update");
        if(!run)throw notFound("Run not found");
        if(run.status!=="needs_review")throw badRequest("Only a run awaiting review can be rejected");
        const waiting=await tx.select().from(agentTaskRunSteps).where(and(eq(agentTaskRunSteps.runId,runId),eq(agentTaskRunSteps.status,"waiting")));
        for(const step of waiting)await tx.update(agentTaskRunSteps).set({status:"skipped",evidence:{...step.evidence,...(step.evidence?.review?{review:{...step.evidence.review,decision:"rejected",actorId:actor.userId??"board",decidedAt:new Date().toISOString()}}:{})}}).where(eq(agentTaskRunSteps.id,step.id));
        await tx.update(agentTaskRuns).set({status:"cancelled",finishedAt:new Date()}).where(eq(agentTaskRuns.id,runId));
        await tx.update(agentTasks).set({revision:sql`${agentTasks.revision} + 1`,status:"cancelled",updatedAt:new Date()}).where(and(eq(agentTasks.id,run.taskId),eq(agentTasks.companyId,companyId)));
        return persistActivity(tx,{companyId,actorType:"user",actorId:actor.userId??"board",agentId:null,runId:actor.runId??null,action:"agent_task.run_rejected",entityType:"agent_task",entityId:run.taskId,details:{runId}});
      });
      publishActivity(publication);
      await executionEvent(db,companyId,runId,"rejected","Human rejected workflow continuation");
      requestAgentTaskScheduling(companyId);
      return this.get(companyId,runId);
    },
  };
}
