#!/usr/bin/env node
// @ts-nocheck
/**
 * codex-openai-gateway — turn the Codex CLI into an OpenAI-compatible HTTP API.
 *
 * Why: dsh talks to models through OpenAI-compatible providers (the pi-ai
 * `openai-completions` route — the same mechanism the kiro-gateway uses for
 * Claude). This gateway lets dsh (and anything that speaks OpenAI) call Codex
 * "like GPT": it exposes `POST /v1/chat/completions` + `GET /v1/models`, and for
 * each request it runs `codex exec` non-interactively and returns the agent's
 * final message in OpenAI shape.
 *
 * It is a single zero-dependency Node script on purpose (only node: builtins) so
 * it adds nothing to the dsh dependency graph and runs with `node` alone.
 *
 * Run:   node scripts/codex-openai-gateway.mjs
 * Point dsh at it with scripts/codex-gateway.patch.yml (see codex-gateway.README.md).
 *
 * Auth: Codex uses its own credentials (`codex login`, or OPENAI_API_KEY in the
 * environment / $CODEX_HOME). This gateway does not handle model auth — it
 * inherits the environment and lets Codex authenticate itself.
 *
 * Config (all via environment):
 *   CODEX_GATEWAY_PORT       listen port (default 8787)
 *   CODEX_GATEWAY_HOST       bind address (default 127.0.0.1)
 *   CODEX_GATEWAY_API_KEY    if set, require `Authorization: Bearer <key>` on requests
 *   CODEX_BIN                explicit path to the codex executable (else auto-resolved)
 *   CODEX_GATEWAY_MODEL      default model when a request omits one (default: codex default)
 *   CODEX_GATEWAY_SANDBOX    read-only | workspace-write | danger-full-access (default read-only)
 *   CODEX_GATEWAY_CWD        working root for codex (default: a fresh temp dir per process)
 *   CODEX_GATEWAY_TIMEOUT_MS per-request timeout (default 300000)
 *   CODEX_HOME               forwarded to codex for isolated auth/config if set
 */

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const PORT = Number(process.env.CODEX_GATEWAY_PORT) || 8787;
const HOST = process.env.CODEX_GATEWAY_HOST || "127.0.0.1";
const API_KEY = (process.env.CODEX_GATEWAY_API_KEY || "").trim();
const DEFAULT_MODEL = (process.env.CODEX_GATEWAY_MODEL || "").trim();
const SANDBOX = (process.env.CODEX_GATEWAY_SANDBOX || "read-only").trim();
const TIMEOUT_MS = Number(process.env.CODEX_GATEWAY_TIMEOUT_MS) || 300_000;

const require_ = createRequire(import.meta.url);

/**
 * Resolve how to invoke codex. Prefer an explicit CODEX_BIN, then the codex
 * executable on PATH, then the npm launcher (`@openai/codex/bin/codex.js`) run
 * under this Node — which does codex's own platform-binary resolution.
 * Returns { command, prefixArgs } so callers prepend prefixArgs before codex args.
 */
function resolveCodex() {
  const explicit = (process.env.CODEX_BIN || "").trim();
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`CODEX_BIN does not exist: ${explicit}`);
    return { command: explicit, prefixArgs: [] };
  }
  // The npm launcher resolves and execs the correct platform binary itself.
  try {
    const launcher = require_.resolve("@openai/codex/bin/codex.js");
    return { command: process.execPath, prefixArgs: [launcher] };
  } catch {
    /* fall through to PATH */
  }
  // Bare `codex` on PATH (the OS resolves the extension on Windows).
  return { command: "codex", prefixArgs: [] };
}

let codexInvocation;
try {
  codexInvocation = resolveCodex();
} catch (err) {
  console.error(`[codex-gateway] cannot resolve codex: ${err.message}`);
  process.exit(1);
}

// One working root for the process (codex writes nothing under read-only sandbox,
// but it still wants a valid cwd and a place for --ephemeral bookkeeping).
const WORK_ROOT = (process.env.CODEX_GATEWAY_CWD || "").trim() || mkdtempSync(path.join(os.tmpdir(), "codex-gw-"));
try {
  mkdirSync(WORK_ROOT, { recursive: true });
} catch {
  /* best effort */
}

/** Render OpenAI chat messages into a single prompt for codex exec. */
function flattenMessages(messages) {
  if (!Array.isArray(messages)) return "";
  const parts = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const role = typeof m.role === "string" ? m.role : "user";
    const content = Array.isArray(m.content)
      ? m.content.map(c => (typeof c === "string" ? c : c && typeof c.text === "string" ? c.text : "")).join("")
      : typeof m.content === "string"
        ? m.content
        : "";
    if (!content.trim()) continue;
    if (role === "system") parts.push(`[System instructions]\n${content}`);
    else if (role === "assistant") parts.push(`[Assistant]\n${content}`);
    else parts.push(`[User]\n${content}`);
  }
  return parts.join("\n\n");
}

/** Run one codex exec turn. Resolves with the agent's final message text. */
function runCodex(prompt, model) {
  return new Promise((resolve, reject) => {
    const lastMessageFile = path.join(os.tmpdir(), `codex-gw-msg-${crypto.randomUUID()}.txt`);
    const args = [
      ...codexInvocation.prefixArgs,
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "--color", "never",
      "--sandbox", SANDBOX,
      "-C", WORK_ROOT,
      "-o", lastMessageFile,
    ];
    const chosenModel = (model || DEFAULT_MODEL || "").trim();
    if (chosenModel) args.push("-m", chosenModel);
    args.push("-"); // read the prompt from stdin

    const child = spawn(codexInvocation.command, args, {
      cwd: WORK_ROOT,
      env: process.env,
      windowsHide: true,
    });
    let stderr = "";
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`codex exec timed out after ${TIMEOUT_MS}ms`));
    }, TIMEOUT_MS);

    child.stdout.on("data", d => { stdout += d.toString(); });
    child.stderr.on("data", d => { stderr += d.toString(); });
    child.on("error", err => {
      clearTimeout(timer);
      reject(new Error(`failed to spawn codex: ${err.message}`));
    });
    child.on("close", code => {
      clearTimeout(timer);
      let finalMessage = "";
      try {
        if (existsSync(lastMessageFile) && statSync(lastMessageFile).isFile()) {
          finalMessage = readFileSync(lastMessageFile, "utf8").trim();
        }
      } catch {
        /* ignore */
      } finally {
        try { rmSync(lastMessageFile, { force: true }); } catch { /* ignore */ }
      }
      if (code !== 0) {
        const diag = stderr.trim() || stdout.trim() || `codex exec exited with code ${code}`;
        reject(new Error(diag.slice(0, 2000)));
        return;
      }
      // Fall back to stdout if --output-last-message produced nothing.
      resolve(finalMessage || stdout.trim());
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 25 * 1024 * 1024) { reject(new Error("request body too large")); req.destroy(); }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function openAiError(res, status, message, type = "invalid_request_error") {
  sendJson(res, status, { error: { message, type } });
}

function authorized(req) {
  if (!API_KEY) return true;
  const header = req.headers["authorization"] || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return token === API_KEY;
}

function chatCompletionObject(model, content) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: now,
    model: model || DEFAULT_MODEL || "codex",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    // Codex exec does not report token counts; report zeros rather than lie.
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

/** Minimal SSE stream: a role delta, the full content in one chunk, then [DONE]. */
function streamChatCompletion(res, model, content) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const base = { id, object: "chat.completion.chunk", created, model: model || DEFAULT_MODEL || "codex" };
  const write = delta => res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  write({ role: "assistant" });
  write({ content });
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const route = url.pathname.replace(/\/+$/, "") || "/";

    if (req.method === "GET" && (route === "/health" || route === "/")) {
      return sendJson(res, 200, { status: "ok", service: "codex-openai-gateway" });
    }

    if (!authorized(req)) return openAiError(res, 401, "Missing or invalid Authorization bearer token.", "authentication_error");

    if (req.method === "GET" && (route === "/v1/models" || route === "/models")) {
      const id = DEFAULT_MODEL || "codex";
      return sendJson(res, 200, { object: "list", data: [{ id, object: "model", created: 0, owned_by: "codex" }] });
    }

    if (req.method === "POST" && (route === "/v1/chat/completions" || route === "/chat/completions")) {
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || "{}");
      } catch {
        return openAiError(res, 400, "Request body is not valid JSON.");
      }
      const prompt = flattenMessages(payload.messages);
      if (!prompt.trim()) return openAiError(res, 400, "`messages` must contain at least one non-empty message.");
      const model = typeof payload.model === "string" ? payload.model : "";
      let content;
      try {
        content = await runCodex(prompt, model);
      } catch (err) {
        return openAiError(res, 502, `codex exec failed: ${err.message}`, "api_error");
      }
      if (payload.stream === true) return streamChatCompletion(res, model, content);
      return sendJson(res, 200, chatCompletionObject(model, content));
    }

    return openAiError(res, 404, `No route for ${req.method} ${route}.`);
  } catch (err) {
    try { openAiError(res, 500, `gateway error: ${err && err.message ? err.message : String(err)}`, "api_error"); } catch { /* ignore */ }
  }
});

server.listen(PORT, HOST, () => {
  const how = codexInvocation.prefixArgs.length ? `${path.basename(codexInvocation.command)} ${codexInvocation.prefixArgs.join(" ")}` : codexInvocation.command;
  console.error(`[codex-gateway] listening on http://${HOST}:${PORT}  (POST /v1/chat/completions)`);
  console.error(`[codex-gateway] codex: ${how}`);
  console.error(`[codex-gateway] sandbox=${SANDBOX} cwd=${WORK_ROOT} model=${DEFAULT_MODEL || "(codex default)"} auth=${API_KEY ? "required" : "open"}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { try { server.close(); } catch { /* ignore */ } process.exit(0); });
}
