import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {AdapterExecutionContext, AdapterExecutionResult} from "../types.js";
import {
    asBoolean,
    asNumber,
    asString,
    asStringArray,
    buildPaperclipEnv,
    buildRuntimeToolsEnv,
    isForbiddenConfigEnvKey,
    isPaperclipRuntimeEnvKey,
    parseObject,
    renderTemplate,
    runChildProcess,
} from "../utils.js";
import {mintGatewayToken} from "../../services/kiro/token.js";
import {ragClient} from "../../services/rag/client.js";

const DEFAULT_PROMPT_TEMPLATE = "{{context.paperclipTaskMarkdown}}";

/**
 * DeepSeek Harness adapter (M1 — local one-shot).
 *
 * Spawns `dsh --profile headless "<prompt>"` in the execution workspace. The
 * task is passed as the positional argument (headless reads it directly). dsh
 * routes model calls to an OpenAI/Anthropic-compatible gateway (kiro-gateway →
 * Kiro); the gateway base URL + API key are provided via env so dsh's pi-ai
 * route (configured in the agent's DSH profile) can reach it and discover models
 * from `GET /v1/models`.
 *
 * M1 scope: local execution only, no remote/sandbox targets, no session resume.
 * The per-run ephemeral gateway (materialized from the requesting user's stored
 * Kiro credentials) is wired in a later milestone; here the gateway coordinates
 * come from adapter config / env.
 */
export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
    const {runId, agent, config, context, onLog, onMeta} = ctx;
    const command = asString(config.command, "dsh");
    // Run dsh in the per-run execution workspace the host prepared (an isolated,
    // sandboxed directory, or a project worktree with the agent's repos). Prefer
    // an explicit config.cwd, then that workspace, and only fall back to the
    // server's own cwd when the host prepared no workspace for this run.
    const cwd = asString(config.cwd, "") || asString(ctx.executionWorkspaceCwd, "") || process.cwd();

    const promptTemplate = asString(config.promptTemplate, DEFAULT_PROMPT_TEMPLATE);
    const templateData = {
        agentId: agent.id,
        companyId: agent.companyId,
        runId,
        agent,
        run: {id: runId},
        context,
    };
    const prompt = renderTemplate(promptTemplate, templateData).trim();
    if (!prompt) {
        return {
            exitCode: 1,
            signal: null,
            timedOut: false,
            errorMessage: "DeepSeek Harness adapter produced an empty prompt (set adapterConfig.promptTemplate).",
        };
    }

    const env: Record<string, string> = {
        ...buildPaperclipEnv(agent, ctx.agentIdentity),
        ...buildRuntimeToolsEnv(ctx.runtimeTools),
    };
    env.PAPERCLIP_RUN_ID = runId;

    // Gateway coordinates for dsh's model route. Config wins over inherited env.
    const gatewayBaseUrl = asString(config.gatewayBaseUrl, process.env.PAPERCLIP_DSH_GATEWAY_URL ?? "");
    const gatewayApiKeyEnv = asString(config.gatewayApiKeyEnv, "KIRO_GATEWAY_API_KEY");
    // Which user's Kiro profile this run uses. Explicit config, else a responsible
    // user the run carries. With one set, mint a per-user tenant token so the
    // always-on gateway resolves THIS user's Kiro credentials.
    const kiroUserId =
        asString(config.kiroUserId, "") ||
        asString((context as Record<string, unknown>).responsibleUserId, "");
    let gatewayKey = asString(config.gatewayApiKey, process.env.PAPERCLIP_DSH_GATEWAY_API_KEY ?? "");
    if (kiroUserId) {
        try {
            gatewayKey = mintGatewayToken(kiroUserId);
        } catch {
            // Signing secret unset: fall back to any static shared key below.
        }
    }
    if (gatewayBaseUrl) env.PAPERCLIP_DSH_GATEWAY_URL = gatewayBaseUrl;
    if (gatewayKey) {
        env.PAPERCLIP_DSH_GATEWAY_API_KEY = gatewayKey;
        // dsh's pi-ai route reads its key from this env var (apiKeyEnv in the profile).
        env[gatewayApiKeyEnv] = gatewayKey;
    }

    // Operator-supplied env (never overriding reserved PAPERCLIP_* keys).
    const envConfig = parseObject(config.env);
    for (const [k, v] of Object.entries(envConfig)) {
        if (typeof v !== "string") continue;
        if (isForbiddenConfigEnvKey(k)) continue;
        if (isPaperclipRuntimeEnvKey(k) && k in env) continue;
        env[k] = v;
    }

    // Give dsh an isolated, disposable home so one run's state never leaks into
    // another (supports many users'/runs' profiles concurrently).
    const dshHome = await mkdtemp(join(tmpdir(), "paperclip-dsh-home-"));
    env.DSH_HOME = dshHome;

    // RAG injection: when enabled, retrieve company knowledge relevant to the task
    // from the rag-service and prepend it to the prompt. Best-effort — knowledge is
    // optional and a retrieval failure must never break the run.
    let finalPrompt = prompt;
    if (asBoolean(config.knowledge, false) && agent.companyId) {
        try {
            const topK = asNumber(config.knowledgeTopK, 5);
            const {results} = await ragClient.search(agent.companyId, {query: prompt, topK});
            if (results.length > 0) {
                const ctx = results
                    .map((r, i) => `[${i + 1}] ${r.title ?? "Untitled"}${r.heading ? ` › ${r.heading}` : ""}\n${r.snippet}`)
                    .join("\n\n");
                finalPrompt = `# Relevant knowledge (from the company knowledge base)\n\n${ctx}\n\n---\n\n${prompt}`;
                if (onLog) await onLog("stdout", `[deepseek_harness] injected ${results.length} knowledge snippet(s) into the prompt.\n`);
            }
        } catch (err) {
            if (onLog) await onLog("stderr", `[deepseek_harness] knowledge retrieval skipped: ${String(err).slice(0, 200)}\n`);
        }
    }

    const json = asBoolean(config.json, false);
    const extraArgs = asStringArray(config.extraArgs);
    const args = ["--profile", "headless", ...(json ? ["--json"] : []), ...extraArgs, finalPrompt];

    const timeoutSec = asNumber(config.timeoutSec, 0);
    const graceSec = asNumber(config.graceSec, 20);

    if (onMeta) {
        await onMeta({
            adapterType: "deepseek_harness",
            command,
            cwd,
            commandArgs: ["--profile", "headless", ...(json ? ["--json"] : []), ...extraArgs, `<prompt ${finalPrompt.length} chars>`],
            commandNotes: gatewayBaseUrl
                ? [`Model route → gateway ${gatewayBaseUrl} (key via ${gatewayApiKeyEnv}).`]
                : ["No gateway configured; dsh will use its profile's own model route."],
        });
    }

    try {
        const proc = await runChildProcess(runId, command, args, {
            cwd,
            env,
            timeoutSec,
            graceSec,
            onLog,
            onSpawn: ctx.onSpawn,
        });

        if (proc.timedOut) {
            return {
                exitCode: proc.exitCode,
                signal: proc.signal,
                timedOut: true,
                errorMessage: `DeepSeek Harness timed out after ${timeoutSec}s`
            };
        }

        const exitCode = proc.exitCode;
        const model = asString(config.model, "") || null;
        if ((exitCode ?? 0) !== 0) {
            // headless prints `dsh: <code>: <message>` to stderr on failure.
            const stderrLine = proc.stderr.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
            return {
                exitCode,
                signal: proc.signal,
                timedOut: false,
                errorMessage: stderrLine || `DeepSeek Harness exited with code ${exitCode ?? -1}`,
                provider: "kiro",
                model,
                resultJson: {stdout: proc.stdout, stderr: proc.stderr},
            };
        }

        return {
            exitCode,
            signal: proc.signal,
            timedOut: false,
            provider: "kiro",
            model,
            summary: proc.stdout.trim() || undefined,
            resultJson: {stdout: proc.stdout, stderr: proc.stderr},
        };
    } finally {
        await rm(dshHome, {recursive: true, force: true}).catch(() => undefined);
    }
}
