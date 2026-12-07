import { spawn } from "node:child_process";
import { agentTaskService } from "./agent-tasks.js";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  agentTasks,
  agentTaskRuns,
  agentTaskRunSteps,
  agents,
  heartbeatRuns,
  issues,
  workflowDefinitions,
  type Db,
} from "@paperclipai/db";
import type {
  AgentTaskPriority,
  AgentTaskRunStatus,
  CreateAgentTaskInput,
  ProposedAgentTask,
  WorkflowGraph,
  WorkflowNode,
} from "@paperclipai/shared";
import { AGENT_TASK_PRIORITIES, emptyAgentTaskSpec } from "@paperclipai/shared";
import { badRequest, notFound } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { persistActivity, publishActivity } from "./activity-log.js";
import { issueService } from "./issues.js";
import {
  queueIssueAssignmentWakeup,
  type IssueAssignmentWakeupDeps,
} from "./issue-assignment-wakeup.js";

/**
 * Optional dependencies. The issue-engine path (flag PAPERCLIP_AGENT_TASK_ENGINE)
 * needs a heartbeat handle to wake the assignee so the engine actually runs the
 * issue it creates. The default direct-dsh path needs none of this.
 */
export interface AgentTaskExecutorDeps {
  heartbeat?: IssueAssignmentWakeupDeps;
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

async function callChat(model: string, messages: ChatMessage[]): Promise<ChatResult> {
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
      signal: controller.signal,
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

/** Locate the deepseek-harness checkout (sibling of the paperclip repo by default). */
function resolveDshDir(): string | null {
  const configured = process.env.DSH_DIR?.trim();
  const candidates = [
    configured,
    path.resolve(process.cwd(), "../deepseek-harness"),
    path.resolve(process.cwd(), "../../deepseek-harness"),
  ].filter((v): v is string => !!v);
  for (const dir of candidates) {
    if (existsSync(path.join(dir, "apps/cli/src/bin.ts"))) return dir;
  }
  return null;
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
    key: envOrDotenv("PAPERCLIP_DSH_GATEWAY_API_KEY", "KIRO_GATEWAY_API_KEY"),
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
 * Run one step through the deepseek-harness (dsh) agent: `dsh --profile headless`
 * reads the task on stdin, does the work as a real agent (tools included), and
 * prints the final answer to stdout. The agent still uses DeepSeek under the hood,
 * so DEEPSEEK_API_KEY must be present in the environment.
 */
async function runViaDsh(system: string, prompt: string): Promise<ChatResult> {
  const dshDir = resolveDshDir();
  if (!dshDir) {
    throw new Error(
      "deepseek-harness checkout not found. Set DSH_DIR to the dsh repo path (the folder containing apps/cli/src/bin.ts).",
    );
  }
  const entry = path.join(dshDir, "apps/cli/src/bin.ts");
  const profile = process.env.PAPERCLIP_DSH_PROFILE?.trim() || "headless";

  // dsh routes model calls through kiro-gateway (OpenAI-compatible → Kiro/Claude),
  // not the DeepSeek API. dsh's default "deepseek-official" route can't reach it, so
  // we overlay a pi-ai (openai-completions) provider route pointed at the gateway and
  // make it the default model. The gateway key is read from KIRO_GATEWAY_API_KEY.
  const { url: gatewayUrl, key: gatewayKey } = gatewayConfig();
  const model = process.env.PAPERCLIP_DSH_MODEL?.trim() || "claude-sonnet-4.5";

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

  const args = ["--import", "tsx/esm", entry, "--profile", profile];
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
      `        baseURL: ${gatewayUrl}`,
      "        models:",
      `          - id: ${model}`,
      "            contextWindow: 200000",
      "- id: agent-default-model",
      "  config:",
      "    provider: kiro-gateway",
      `    model: ${model}`,
      "",
    ].join("\n");
    await writeFile(patchPath, patchYaml, "utf8");
    args.push("--patch", patchPath);
  }
  args.push("-");

  const fullPrompt = `${system}\n\n---\n\n${prompt}`;

  try {
    return await new Promise<ChatResult>((resolve, reject) => {
      const child = spawn("node", args, { cwd: dshDir, env, windowsHide: true });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("dsh run timed out after 10 minutes."));
      }, 600_000);
      child.stdout.on("data", chunk => { stdout += chunk.toString(); });
      child.stderr.on("data", chunk => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        const answer = stdout.trim();
        const diag = stderr.split(/\r?\n/).map(l => l.trim()).filter(Boolean).pop() ?? "";
        if (code !== 0 || !answer) {
          reject(new Error(diag || answer || `dsh exited with code ${code}`));
          return;
        }
        resolve({ content: answer });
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

function taskBrief(task: { title: string; type: string; spec: Record<string, unknown> }): string {
  const s = task.spec as Record<string, string | undefined>;
  const parts = [
    `Task: ${task.title} (${task.type})`,
    s.objective ? `Objective: ${s.objective}` : "",
    s.scope ? `Scope: ${s.scope}` : "",
    s.exclude ? `Out of scope: ${s.exclude}` : "",
    s.expect ? `Expected behavior: ${s.expect}` : "",
    s.criteria ? `Acceptance criteria: ${s.criteria}` : "",
  ];
  return parts.filter(Boolean).join("\n");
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
    runId: string;
    proposals: ProposedAgentTask[];
  }): Promise<{ id: string; title: string }[]> {
    const proposals = args.proposals.slice(0, MAX_SPAWNED_TASKS_PER_STEP);
    // Pass 1: create every task first so dependency keys can resolve to real ids.
    const created: { id: string; title: string }[] = [];
    const keyToId = new Map<string, string>();
    const byId = new Map<string, ProposedAgentTask>();
    for (const proposal of proposals) {
      const input: CreateAgentTaskInput = {
        title: proposal.title.slice(0, 300),
        type: args.parentType,
        priority: proposal.priority,
        projectId: args.parentProjectId ?? undefined,
        spec: {
          ...emptyAgentTaskSpec(),
          objective: proposal.objective,
          scope: proposal.scope,
          exclude: proposal.exclude,
          expect: proposal.expect,
          criteria: proposal.criteria,
        },
      };
      try {
        const task = await tasks_.create(args.companyId, args.actor, input);
        keyToId.set(proposal.key, task.id);
        byId.set(task.id, proposal);
        created.push({ id: task.id, title: task.title });
      } catch {
        // Skip a proposal that fails validation/creation; keep creating the rest.
      }
    }
    // Pass 2: wire dependencies (keys → created ids) and set each task's start state.
    // A task with unmet dependencies starts `blocked`; otherwise `ready` (runnable).
    for (const { id } of created) {
      const proposal = byId.get(id)!;
      const depIds = (proposal.dependsOn ?? [])
        .map(key => keyToId.get(key))
        .filter((v): v is string => !!v && v !== id);
      await db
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
  }): Promise<{ issueId: string; result: ChatResult }> {
    if (!deps.heartbeat) {
      throw new Error(
        "Agent-task engine mode is on (PAPERCLIP_AGENT_TASK_ENGINE) but no heartbeat is wired into the executor.",
      );
    }
    const assigneeAgentId = await ensureEngineAgent(input.companyId);
    const issue = await issues_.create(input.companyId, {
      title: input.title.slice(0, 200),
      description: input.description,
      status: "todo",
      assigneeAgentId,
      createdByUserId: input.createdByUserId,
      createdByAgentId: input.createdByAgentId,
      allowDuplicate: true,
    });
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
        return { issueId: issue.id, result: { content: stdout } };
      }
      if (Date.now() > deadline) {
        throw new Error("Engine run did not finish within 15 minutes.");
      }
    }
  }

  async function loadTask(companyId: string, taskId: string) {
    return agentTaskService(db).read(companyId, taskId);
  }

  /** Execute the run in the background; persists each step as it goes. */
  async function execute(companyId: string, runId: string) {
    const [run] = await db.select().from(agentTaskRuns).where(eq(agentTaskRuns.id, runId));
    if (!run) return;
    const steps = await db
      .select()
      .from(agentTaskRunSteps)
      .where(eq(agentTaskRunSteps.runId, runId))
      .orderBy(asc(agentTaskRunSteps.stepOrder));
    const task = await loadTask(companyId, run.taskId);

    let nodeMap = new Map<string, WorkflowNode>();
    if (run.workflowDefinitionId) {
      const [wf] = await db.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, run.workflowDefinitionId));
      if (wf) nodeMap = new Map(((wf.graph as WorkflowGraph).nodes ?? []).map(n => [n.id, n]));
    }

    await setRunStatus(db, runId, "running", { startedAt: new Date() });
    await db.update(agentTasks).set({ status: "running", updatedAt: new Date() }).where(eq(agentTasks.id, task.id));

    const brief = taskBrief(task as unknown as { title: string; type: string; spec: Record<string, unknown> });
    const transcript: string[] = [];
    let finalStatus: AgentTaskRunStatus = "completed";
    let runError: string | null = null;
    // A step may raise blocking questions (hybrid missing-info mode) → the task
    // goes needs_input and the run stops for a human to answer.
    let needsInput = false;

    for (const step of steps) {
      if (step.nodeType === "approval") {
        await db
          .update(agentTaskRunSteps)
          .set({ status: "completed", output: "Approval gate reached — awaiting human review.", startedAt: new Date(), finishedAt: new Date() })
          .where(eq(agentTaskRunSteps.id, step.id));
        finalStatus = "needs_review";
        break;
      }
      if (step.nodeType !== "agent") {
        await db
          .update(agentTaskRunSteps)
          .set({ status: "skipped", startedAt: new Date(), finishedAt: new Date() })
          .where(eq(agentTaskRunSteps.id, step.id));
        continue;
      }
      const node = nodeMap.get(step.nodeId);
      const useEngine = engineEnabled();
      const useDsh = isDshRuntime(node?.runtime);
      const model = useEngine
        ? `engine · ${process.env.PAPERCLIP_DSH_MODEL?.trim() || "claude-sonnet-4.5"}`
        : useDsh
          ? `dsh · ${process.env.PAPERCLIP_DSH_MODEL?.trim() || "claude-sonnet-4.5"}`
          : step.model || providerConfig().defaultModel;
      const system = personaFor(
        node ?? ({ id: step.nodeId, name: step.nodeName, type: "agent", role: step.role ?? "" } as WorkflowNode),
        step.agentName,
      );
      const context = transcript.length
        ? `Work done by previous roles so far:\n\n${transcript.join("\n\n---\n\n")}`
        : "No prior steps — you are first.";
      const userMsg = `${brief}\n\n${context}\n\nNow perform your role's step.\n${CLARIFICATION_PROTOCOL_PROMPT}\n${SPAWN_PROTOCOL_PROMPT}`;

      await db
        .update(agentTaskRunSteps)
        .set({ status: "running", model, prompt: userMsg, startedAt: new Date() })
        .where(eq(agentTaskRunSteps.id, step.id));

      try {
        let result: ChatResult;
        if (useEngine) {
          // Run the step through the core issue engine: a real issue + run that
          // carries the engine's workspace, claim/lease, recovery, approval,
          // monitor, budget and activity. The step links the issue it created.
          const engineRun = await runViaEngine({
            companyId,
            title: `${step.role || step.nodeName} — ${task.title}`,
            description: `${system}\n\n---\n\n${userMsg}`,
            createdByUserId: run.createdByUserId,
            createdByAgentId: run.createdByAgentId,
            // Link the issue the moment it exists, so the step shows it while running.
            onIssueCreated: async createdIssueId => {
              await db
                .update(agentTaskRunSteps)
                .set({ issueId: createdIssueId })
                .where(eq(agentTaskRunSteps.id, step.id));
            },
          });
          result = engineRun.result;
        } else {
          result = useDsh
            ? await runViaDsh(system, userMsg)
            : await callChat(model, [
                { role: "system", content: system },
                { role: "user", content: userMsg },
              ]);
        }
        await db
          .update(agentTaskRunSteps)
          .set({
            status: "completed",
            output: result.content,
            usage: { promptTokens: result.promptTokens, completionTokens: result.completionTokens },
            finishedAt: new Date(),
          })
          .where(eq(agentTaskRunSteps.id, step.id));
        transcript.push(`### ${step.role || step.nodeName}\n${result.content}`);

        // The agent may have proposed follow-up tasks — record them for human
        // approval (nothing is created until the run is approved).
        await proposeTasksFromStep({ stepId: step.id, output: result.content }).catch(() => {
          // Proposing is best-effort; never let it fail the run.
        });

        // Hybrid missing-info: record any questions/assumptions; blocking questions
        // stop the run so a human can answer before work continues.
        const clarifications = parseClarifications(result.content);
        if (clarifications) {
          await db
            .update(agentTaskRunSteps)
            .set({ clarifications })
            .where(eq(agentTaskRunSteps.id, step.id));
          if (clarifications.questions.length > 0) {
            needsInput = true;
            finalStatus = "needs_review";
            break;
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await db
          .update(agentTaskRunSteps)
          .set({ status: "failed", error: message.slice(0, 2000), finishedAt: new Date() })
          .where(eq(agentTaskRunSteps.id, step.id));
        finalStatus = "failed";
        runError = message.slice(0, 2000);
        break;
      }
    }

    await setRunStatus(db, runId, finalStatus, { finishedAt: new Date(), error: runError });
    const taskStatus = needsInput
      ? "needs_input"
      : finalStatus === "completed"
        ? "completed"
        : finalStatus === "failed"
          ? "blocked"
          : "needs_review";
    await db.update(agentTasks).set({ status: taskStatus, updatedAt: new Date() }).where(eq(agentTasks.id, task.id));
    // When a task finishes, promote any dependents whose blockers are now all done.
    if (taskStatus === "completed") {
      await tasks_.unblockDependents(companyId, task.id).catch(() => {});
    }
  }

  return {
    async start(companyId: string, actor: AuthorizationActor, taskId: string, input: { model?: string }) {
      const task = await loadTask(companyId, taskId);
      // Dependency ordering: refuse to run while any declared dependency is unfinished.
      // Checks real dependency completion (not the "blocked" status, which a failed run
      // also sets — a failed task with no deps must still be re-runnable).
      const deps = task.dependsOnTaskIds ?? [];
      if (deps.length > 0) {
        const depRows = await db
          .select({ id: agentTasks.id, status: agentTasks.status })
          .from(agentTasks)
          .where(and(eq(agentTasks.companyId, companyId), inArray(agentTasks.id, deps)));
        const unmet = deps.filter(depId => depRows.find(row => row.id === depId)?.status !== "completed");
        if (unmet.length > 0) {
          throw badRequest("Task is blocked by unfinished dependencies — complete those tasks first.");
        }
      }
      if (!task.workflowDefinitionId) {
        throw badRequest("Task has no workflow — bind a workflow before running it.");
      }
      const [workflow] = await db
        .select()
        .from(workflowDefinitions)
        .where(and(eq(workflowDefinitions.id, task.workflowDefinitionId), eq(workflowDefinitions.companyId, companyId)));
      if (!workflow) throw badRequest("Workflow not found in this company");

      const graph = workflow.graph as WorkflowGraph;
      const ordered = orderNodes(graph);
      if (ordered.filter(n => n.type === "agent").length === 0) {
        throw badRequest("Workflow has no agent steps to run.");
      }

      // Resolve bound agent names up front (company-scoped).
      const agentIds = [...new Set(ordered.map(n => n.agentId).filter((v): v is string => !!v))];
      const agentRows = agentIds.length
        ? await db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.companyId, companyId))
        : [];
      const agentName = new Map(agentRows.map(a => [a.id, a.name]));

      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [run] = await tx
          .insert(agentTaskRuns)
          .values({
            companyId,
            taskId,
            workflowDefinitionId: task.workflowDefinitionId,
            status: "queued",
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
          ...(actor.type === "agent"
            ? { actorType: "agent" as const, actorId: actor.agentId!, agentId: actor.agentId! }
            : { actorType: "user" as const, actorId: actor.userId ?? "board" }),
          runId: actor.runId ?? null,
          action: "agent_task.run_started",
          entityType: "agent_task",
          entityId: taskId,
          details: { runId: run.id, workflowDefinitionId: task.workflowDefinitionId },
        });
        return { run, publication };
      });
      publishActivity(result.publication);

      // Fire-and-forget: run executes in the background, steps stream into the DB.
      void execute(companyId, result.run.id).catch(async error => {
        const message = error instanceof Error ? error.message : String(error);
        await setRunStatus(db, result.run.id, "failed", { finishedAt: new Date(), error: message.slice(0, 2000) }).catch(() => {});
      });

      return result.run;
    },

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
      return { ...run, steps };
    },

    /**
     * Human approval of a run's proposed tasks: creates the real agent tasks from
     * every step's proposals (status `ready`), links them on the step, and settles
     * the run `completed`. This is the governed gate — agents only ever propose;
     * tasks reach the board when a human approves here.
     */
    async approve(companyId: string, actor: AuthorizationActor, runId: string) {
      const [run] = await db
        .select()
        .from(agentTaskRuns)
        .where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.id, runId)));
      if (!run) throw notFound("Run not found");
      if (run.status === "queued" || run.status === "running") {
        throw badRequest("Run is still executing — wait for it to reach review before approving.");
      }
      const steps = await db
        .select()
        .from(agentTaskRunSteps)
        .where(eq(agentTaskRunSteps.runId, runId))
        .orderBy(asc(agentTaskRunSteps.stepOrder));
      const task = await loadTask(companyId, run.taskId);

      let totalCreated = 0;
      for (const step of steps) {
        const proposals = (step.proposedTasks ?? []) as ProposedAgentTask[];
        if (step.spawnedTasks || proposals.length === 0) continue; // already created / none
        const created = await createTasksFromProposals({
          companyId,
          actor,
          parentType: task.type,
          parentProjectId: task.projectId ?? null,
          runId,
          proposals,
        });
        if (created.length > 0) {
          await db
            .update(agentTaskRunSteps)
            .set({ spawnedTasks: created })
            .where(eq(agentTaskRunSteps.id, step.id));
          totalCreated += created.length;
        }
      }

      await setRunStatus(db, runId, "completed", { finishedAt: new Date() });
      await db
        .update(agentTasks)
        .set({ status: "completed", updatedAt: new Date() })
        .where(eq(agentTasks.id, task.id));

      const { publication } = await persistActivity(db, {
        companyId,
        ...(actor.type === "agent"
          ? { actorType: "agent" as const, actorId: actor.agentId!, agentId: actor.agentId! }
          : { actorType: "user" as const, actorId: actor.userId ?? "board" }),
        runId: actor.runId ?? null,
        action: "agent_task.run_approved",
        entityType: "agent_task",
        entityId: task.id,
        details: { runId, tasksCreated: totalCreated },
      });
      publishActivity(publication);

      return this.get(companyId, runId);
    },

    /**
     * Human rejection: discard the run's proposals (create nothing) and settle the
     * run `cancelled`. The proposals stay recorded on the steps as an audit trail.
     */
    async reject(companyId: string, actor: AuthorizationActor, runId: string) {
      const [run] = await db
        .select()
        .from(agentTaskRuns)
        .where(and(eq(agentTaskRuns.companyId, companyId), eq(agentTaskRuns.id, runId)));
      if (!run) throw notFound("Run not found");
      if (run.status === "queued" || run.status === "running") {
        throw badRequest("Run is still executing — wait for it to reach review before rejecting.");
      }
      await setRunStatus(db, runId, "cancelled", { finishedAt: new Date() });

      const { publication } = await persistActivity(db, {
        companyId,
        ...(actor.type === "agent"
          ? { actorType: "agent" as const, actorId: actor.agentId!, agentId: actor.agentId! }
          : { actorType: "user" as const, actorId: actor.userId ?? "board" }),
        runId: actor.runId ?? null,
        action: "agent_task.run_rejected",
        entityType: "agent_task",
        entityId: run.taskId,
        details: { runId },
      });
      publishActivity(publication);

      return this.get(companyId, runId);
    },
  };
}
