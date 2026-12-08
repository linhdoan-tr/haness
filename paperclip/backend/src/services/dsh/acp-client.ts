/**
 * Minimal Agent Client Protocol (ACP) client for driving a persistent `dsh`
 * worker (`dsh --profile acp`) over its stdio. This is the transport the warm
 * pool reuses so each model call is a `session/new` + `session/prompt` on an
 * already-booted worker, instead of spawning (and tsx-transpiling) a fresh dsh
 * process per call.
 *
 * dsh's ACP bridge (deepseek-harness/packages/acp/acp) implements the standard
 * `@agentclientprotocol/sdk` surface: initialize, session/new {cwd}, session/prompt,
 * session/cancel, session/close. Assistant text arrives as `session/update`
 * notifications with `agent_message_chunk` text content; the turn resolves with a
 * StopReason. Permission requests are auto-allowed (allow-once), matching the
 * existing one-shot adapter where dsh runs its tools freely inside the workspace.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import {
  client as createAcpClientApp,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type Stream,
} from "@agentclientprotocol/sdk";
import { resolveDshLaunch } from "../../adapters/deepseek-harness/launch.js";

export interface AcpRunArgs {
  /** Combined system + user prompt (ACP carries one prompt content list). */
  text: string;
  /** Absolute working directory for this turn's session. */
  cwd: string;
  signal?: AbortSignal;
}

export interface AcpRunResult {
  content: string;
  stopReason: string;
}

/** A persistent, single-tenant ACP connection to one booted dsh worker. */
export interface AcpConnection {
  /** Negotiate protocol + capabilities. Call once before the first run. */
  initialize(): Promise<void>;
  /** One turn: session/new {cwd} → session/prompt → session/close. */
  run(args: AcpRunArgs): Promise<AcpRunResult>;
  /** Tear the connection down (does not kill any owning child process). */
  dispose(): Promise<void>;
}

/**
 * Wrap a bidirectional ACP byte stream as a single-tenant connection. The worker
 * runs one turn at a time, so a single "active turn" collector accumulates the
 * assistant text for the in-flight session.
 */
export function createAcpConnection(stream: Stream): AcpConnection {
  // Only one prompt is in flight per worker (single-tenant lease), so a single
  // collector keyed by the active session id is enough to route text chunks.
  let active: { sessionId: string; text: string } | null = null;

  const app = createAcpClientApp({ name: "paperclip-dsh-pool" })
    .onNotification(methods.client.session.update, ({ params }: { params: SessionNotification }) => {
      const update = params.update;
      if (
        active &&
        params.sessionId === active.sessionId &&
        update.sessionUpdate === "agent_message_chunk" &&
        update.content.type === "text"
      ) {
        active.text += update.content.text;
      }
      return Promise.resolve();
    })
    .onRequest(
      methods.client.session.requestPermission,
      (_request: { params: RequestPermissionRequest }): RequestPermissionResponse =>
        // Auto-allow: the worker acts inside its per-turn workspace, matching the
        // existing one-shot adapter which runs dsh tools without a human gate.
        ({ outcome: { outcome: "selected", optionId: "allow-once" } }),
    );

  const agent = app.connect(stream).agent;

  return {
    async initialize() {
      await agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      });
    },

    async run({ text, cwd, signal }) {
      signal?.throwIfAborted();
      const { sessionId } = await agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
      active = { sessionId, text: "" };
      const onAbort = (): void => {
        void agent.notify(methods.agent.session.cancel, { sessionId });
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await agent.request(methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text }],
        });
        return { content: active?.text ?? "", stopReason: String(response.stopReason) };
      } finally {
        signal?.removeEventListener("abort", onAbort);
        active = null;
        // Free session resources; best-effort (worker disposal is the backstop).
        await agent.request(methods.agent.session.close, { sessionId }).catch(() => undefined);
      }
    },

    async dispose() {
      // The stream closes when the owning child's stdio closes; the pool kills
      // the child. Nothing to actively tear down here.
    },
  };
}

/** A booted dsh ACP worker: a child process plus its initialized connection. */
export interface DshAcpWorker {
  readonly conn: AcpConnection;
  alive(): boolean;
  dispose(): Promise<void>;
}

/** Options for spawning one ACP worker process. */
export interface SpawnWorkerOptions {
  model: string;
  gatewayUrl: string;
  /** Per-user minted gateway token; placed in the worker env for its lifetime. */
  gatewayKey: string;
  /** Env var the dsh gateway route reads the key from (default KIRO_GATEWAY_API_KEY). */
  gatewayApiKeyEnv?: string;
}

/**
 * The gateway model-route patch for the acp profile. Besides inserting the
 * kiro-gateway provider route and overriding `agent-default-model` (as the
 * one-shot path does), it MUST set the `acp` plugin's own `provider`/`model`:
 * the ACP bridge creates each session's agent from the `acp` plugin config
 * (deepseek-harness/packages/acp/acp/src/index.ts:446-447), which otherwise
 * stays on the profile default (`deepseek-official`) and ignores the route.
 */
function gatewayPatch(gatewayUrl: string, gatewayApiKeyEnv: string, model: string): string {
  return [
    "- insert:",
    "    - id: llm-pi-ai-kiro-gateway",
    "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
    "      config:",
    "        provider: kiro-gateway",
    "        displayName: Kiro Gateway",
    `        apiKeyEnv: ${JSON.stringify(gatewayApiKeyEnv)}`,
    "        api: openai-completions",
    `        baseURL: ${JSON.stringify(gatewayUrl)}`,
    "        models:",
    `          - id: ${JSON.stringify(model)}`,
    "            contextWindow: 200000",
    "- id: agent-default-model",
    "  config:",
    "    provider: kiro-gateway",
    `    model: ${JSON.stringify(model)}`,
    "- id: acp",
    "  config:",
    "    provider: kiro-gateway",
    `    model: ${JSON.stringify(model)}`,
    "",
  ].join("\n");
}

/**
 * Spawn `dsh --profile acp` with the gateway model route and return an initialized
 * connection. Each worker gets an isolated, disposable DSH_HOME; the gateway token
 * lives in the worker env (so a worker is single-user — the pool keys workers by user).
 */
export async function spawnDshAcpWorker(options: SpawnWorkerOptions): Promise<DshAcpWorker> {
  const launch = resolveDshLaunch();
  const gatewayApiKeyEnv = options.gatewayApiKeyEnv ?? "KIRO_GATEWAY_API_KEY";
  const home = await mkdtemp(path.join(os.tmpdir(), "paperclip-dsh-acp-home-"));
  const patchPath = path.join(home, "paperclip-gateway.patch.yml");
  await writeFile(patchPath, gatewayPatch(options.gatewayUrl, gatewayApiKeyEnv, options.model), "utf8");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: home,
    PAPERCLIP_DSH_GATEWAY_URL: options.gatewayUrl,
    PAPERCLIP_DSH_GATEWAY_API_KEY: options.gatewayKey,
    [gatewayApiKeyEnv]: options.gatewayKey,
  };

  const args = [...launch.prefixArgs, "--profile", "acp", "--patch", patchPath];
  const child: ChildProcess = spawn(launch.command, args, {
    cwd: launch.sourceDirectory ?? process.cwd(),
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (!child.stdin || !child.stdout) {
    child.kill("SIGKILL");
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
    throw new Error("dsh ACP worker did not expose stdio");
  }

  let exited = false;
  child.once("exit", () => { exited = true; });
  // Keep stderr drained so the pipe never blocks the child.
  child.stderr?.on("data", () => {});

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );
  const conn = createAcpConnection(stream);

  try {
    await conn.initialize();
  } catch (error) {
    child.kill("SIGKILL");
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  return {
    conn,
    alive: () => !exited && child.exitCode === null,
    async dispose() {
      try {
        if (!exited) child.kill("SIGKILL");
      } finally {
        await rm(home, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
