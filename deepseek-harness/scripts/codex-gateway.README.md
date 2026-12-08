# Codex → OpenAI gateway (dsh integration)

Make the Codex CLI callable as an OpenAI-compatible API, and let **dsh call Codex
like GPT** through its existing `openai-completions` provider route — the same
mechanism dsh already uses to reach Claude via the kiro-gateway.

Two files:

- [`codex-openai-gateway.mjs`](./codex-openai-gateway.mjs) — a zero-dependency Node
  HTTP server. For each `POST /v1/chat/completions` it runs `codex exec`
  non-interactively and returns the agent's final message in OpenAI shape.
- [`codex-gateway.patch.yml`](./codex-gateway.patch.yml) — a dsh patch that points
  the agent's default model at the gateway.

## Why a gateway (not a new dsh provider)

dsh talks to models through OpenAI-compatible providers (the pi-ai
`openai-completions` route). Codex is a coding **agent**, not an HTTP model, so we
put a thin shim in front of it: the shim turns Codex into an OpenAI endpoint, and
dsh treats it as just another GPT-style provider. No change to `packages/`, no new
dependency — only Node builtins.

## 1. Prerequisites

- `codex` reachable: on `PATH`, or installed as `@openai/codex` (auto-resolved via
  its npm launcher), or pointed to with `CODEX_BIN=/abs/path/to/codex`.
- Codex authenticated: `codex login` (ChatGPT) **or** `OPENAI_API_KEY` in the
  environment. The gateway does **not** handle model auth; it inherits the env and
  lets Codex authenticate itself.

## 2. Run the gateway

```bash
# optional shared secret between gateway and dsh
export CODEX_GATEWAY_API_KEY=some-shared-secret
node scripts/codex-openai-gateway.mjs
# [codex-gateway] listening on http://127.0.0.1:8787  (POST /v1/chat/completions)
```

Smoke test with curl:

```bash
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H "authorization: Bearer $CODEX_GATEWAY_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"gpt-5-codex","messages":[{"role":"user","content":"Say hello in one word."}]}'
```

## 3. Point dsh at it

```bash
export CODEX_GATEWAY_API_KEY=some-shared-secret   # same value as the gateway
dsh --patch scripts/codex-gateway.patch.yml -
```

The patch inserts a pi-ai provider `codex-gateway` (`api: openai-completions`,
`baseURL: http://127.0.0.1:8787/v1`) and sets it as `agent-default-model`. dsh now
sends every model call to the gateway, which runs Codex.

## 4. Configuration (environment)

| Variable | Default | Meaning |
| --- | --- | --- |
| `CODEX_GATEWAY_PORT` | `8787` | Listen port |
| `CODEX_GATEWAY_HOST` | `127.0.0.1` | Bind address |
| `CODEX_GATEWAY_API_KEY` | _(open)_ | If set, requires `Authorization: Bearer <key>` |
| `CODEX_BIN` | _(auto)_ | Explicit path to the codex executable |
| `CODEX_GATEWAY_MODEL` | _(codex default)_ | Model to use when a request omits one |
| `CODEX_GATEWAY_SANDBOX` | `read-only` | `read-only` \| `workspace-write` \| `danger-full-access` |
| `CODEX_GATEWAY_CWD` | _(fresh temp dir)_ | Codex working root |
| `CODEX_GATEWAY_TIMEOUT_MS` | `300000` | Per-request timeout |
| `CODEX_HOME` | _(unset)_ | Forwarded to codex for isolated auth/config |

## 5. Coexistence with the kiro-gateway (no impact)

This integration is **fully isolated** from the existing kiro-gateway (Claude)
route and changes nothing about it:

| | Codex gateway | kiro-gateway (existing) |
| --- | --- | --- |
| Provider id | `codex-gateway` | `kiro-gateway` |
| API-key env | `CODEX_GATEWAY_API_KEY` | `KIRO_GATEWAY_API_KEY` |
| baseURL / port | `127.0.0.1:8787` | `:8000` |
| How it's applied | this static patch, opt-in per run | injected at runtime by Paperclip's `runViaDsh` into its own temp `DSH_HOME` |

- Nothing kiro-related was edited — only three new files under `scripts/` were added.
- dsh headless selects its model through the `agent-default-model` node, so each
  run uses **one** route: start a run with `--patch codex-gateway.patch.yml` to use
  Codex, or use the normal kiro flow to use Claude. They are per-run alternatives.
- **Do not load both patches in the same run** — dsh applies patches in order, so
  whichever sets `agent-default-model` last would win. Pick one per run.

## 6. Known limits (be aware)

- **Chat shape over an agent.** The gateway maps a chat request to one `codex exec`
  turn and returns only the final message. Codex's intermediate tool steps are not
  streamed back as OpenAI tool-calls; `stream: true` is supported but emits the
  full answer as a single chunk.
- **Sandbox default is `read-only`** so a chat-style call never edits the FS. For
  agentic file edits, set `CODEX_GATEWAY_SANDBOX=workspace-write` and a writable
  `CODEX_GATEWAY_CWD`.
- **No token accounting.** `codex exec` does not report token counts; `usage` is
  returned as zeros.
- **Stateless.** Each request is an independent `--ephemeral` session; there is no
  multi-turn memory beyond the messages sent in the request.
- **Not yet verified live here.** Written against `codex exec` (codex `0.153.x`);
  run the smoke test above in an environment with Codex authenticated to confirm.
