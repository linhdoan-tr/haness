import {mkdir, mkdtemp, rm, writeFile, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {isBmadRole} from "@paperclipai/shared";
import {getBmadPersona, getBmadWorkspaceFiles} from "@paperclipai/bmad-catalog";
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
import {resolveDshLaunch} from "./launch.js";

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
 * Local execution uses a signed token for the persisted run owner. The shared
 * gateway resolves that user's encrypted Kiro profile; missing identity or
 * signing configuration fails before launching dsh.
 */
export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
    const {runId, agent, config, context, onLog, onMeta} = ctx;
    const launch = resolveDshLaunch(config);
    const command = launch.command;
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
    // The persisted run owner is supplied by the host, never by agent config.
    const kiroUserId = asString(context.responsibleUserId, "");
    if (!kiroUserId) {
        throw new Error("A responsible Paperclip user is required. Configure your Kiro profile in Agents > Profile.");
    }
    if (!gatewayBaseUrl) throw new Error("Set gatewayBaseUrl or PAPERCLIP_DSH_GATEWAY_URL to the tenant-enabled Kiro gateway.");
    const gatewayKey = mintGatewayToken(kiroUserId);
    if (gatewayBaseUrl) env.PAPERCLIP_DSH_GATEWAY_URL = gatewayBaseUrl;
    env.PAPERCLIP_DSH_GATEWAY_API_KEY = gatewayKey;
    env[gatewayApiKeyEnv] = gatewayKey;

    // Operator-supplied env (never overriding reserved PAPERCLIP_* keys).
    const envConfig = parseObject(config.env);
    for (const [k, v] of Object.entries(envConfig)) {
        if (typeof v !== "string") continue;
        if (k === gatewayApiKeyEnv || k === "KIRO_GATEWAY_API_KEY") continue;
        if (isForbiddenConfigEnvKey(k)) continue;
        if (isPaperclipRuntimeEnvKey(k) && k in env) continue;
        env[k] = v;
    }

    let finalPrompt = prompt;
    const instructionsFile = asString(config.instructionsFilePath, "").trim();
    if (instructionsFile) {
        const instructions = await readFile(resolve(cwd, instructionsFile), "utf8");
        if (!instructions.trim()) throw new Error("The configured agent instructions file is empty.");
        finalPrompt = `# Agent instructions\n\n${instructions}\n\n---\n\n${prompt}`;
    }

    // Give dsh an isolated, disposable home so one run's state never leaks into
    // another (supports many users'/runs' profiles concurrently).
    const dshHome = await mkdtemp(join(tmpdir(), "paperclip-dsh-home-"));
    env.DSH_HOME = dshHome;

    // RAG injection: when enabled, retrieve company knowledge relevant to the task
    // from the rag-service and prepend it to the prompt. Best-effort — knowledge is
    // optional and a retrieval failure must never break the run.
    if (asBoolean(config.knowledge, false) && agent.companyId) {
        try {
            const topK = asNumber(config.knowledgeTopK, 5);
            const {results} = await ragClient.search(agent.companyId, {query: prompt, topK});
            if (results.length > 0) {
                const ctx = results
                    .map((r, i) => `[${i + 1}] ${r.title ?? "Untitled"}${r.heading ? ` › ${r.heading}` : ""}\n${r.snippet}`)
                    .join("\n\n");
                finalPrompt = `# Relevant knowledge (from the company knowledge base)\n\n${ctx}\n\n---\n\n${finalPrompt}`;
                if (onLog) await onLog("stdout", `[deepseek_harness] injected ${results.length} knowledge snippet(s) into the prompt.\n`);
            }
        } catch (err) {
            if (onLog) await onLog("stderr", `[deepseek_harness] knowledge retrieval skipped: ${String(err).slice(0, 200)}\n`);
        }
    }

    // BMAD integration: when the agent's role is one of the hard-coded BMAD
    // roles, carry BMAD into the run. Materialize the full .bmad-core asset
    // bundle (agents/tasks/templates/checklists/data/workflows) into the
    // execution workspace so the agent can load its dependencies by their
    // {root}/{type}/{name} paths, and prepend the role's persona so dsh adopts
    // the BMAD agent. Best-effort: a failure here must never break the run.
    const bmadRole = asString((agent as {role?: string | null}).role, "");
    if (isBmadRole(bmadRole)) {
        try {
            const files = getBmadWorkspaceFiles();
            await Promise.all(files.map(async (f) => {
                const target = join(cwd, f.path);
                await mkdir(dirname(target), {recursive: true});
                await writeFile(target, f.content, "utf8");
            }));
            const persona = getBmadPersona(bmadRole);
            if (persona) {
                finalPrompt =
                    `# BMAD agent persona (role: ${bmadRole})\n\n` +
                    `You are operating as the following BMAD-METHOD agent. Adopt this persona and follow its activation-instructions. ` +
                    `The complete BMAD method assets are available in this workspace under \`.bmad-core/\` ` +
                    `(agents, tasks, templates, checklists, data, workflows); when a command needs a dependency, ` +
                    `load it from its \`.bmad-core/{type}/{name}\` path.\n\n` +
                    `${persona}\n\n---\n\n${finalPrompt}`;
            }
            if (onLog) await onLog("stdout", `[deepseek_harness] BMAD role '${bmadRole}': materialized ${files.length} .bmad-core file(s)${persona ? " and injected persona" : ""}.\n`);
        } catch (err) {
            if (onLog) await onLog("stderr", `[deepseek_harness] BMAD injection skipped: ${String(err).slice(0, 200)}\n`);
        }
    }

    const json = asBoolean(config.json, false);
    const extraArgs = asStringArray(config.extraArgs);
    const model = asString(config.model, process.env.PAPERCLIP_DSH_MODEL ?? "claude-sonnet-4.5");
    const patchPath = join(dshHome, "paperclip-gateway.patch.yml");
    const gatewayPatch = [
        "- insert:",
        "    - id: llm-pi-ai-kiro-gateway",
        "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
        "      config:",
        "        provider: kiro-gateway",
        "        displayName: Kiro Gateway",
        `        apiKeyEnv: ${JSON.stringify(gatewayApiKeyEnv)}`,
        "        api: openai-completions",
        `        baseURL: ${JSON.stringify(gatewayBaseUrl)}`,
        "        models:",
        `          - id: ${JSON.stringify(model)}`,
        "            contextWindow: 200000",
        "- id: agent-default-model",
        "  config:",
        "    provider: kiro-gateway",
        `    model: ${JSON.stringify(model)}`,
        "",
    ].join("\n");
    await writeFile(patchPath, gatewayPatch, "utf8");
    const args = [...launch.prefixArgs, "--profile", "headless", ...(json ? ["--json"] : []), ...extraArgs, "--patch", patchPath, finalPrompt];

    const timeoutSec = asNumber(config.timeoutSec, 0);
    const graceSec = asNumber(config.graceSec, 20);

    if (onMeta) {
        await onMeta({
            adapterType: "deepseek_harness",
            command,
            cwd,
            commandArgs: [...launch.prefixArgs, "--profile", "headless", ...(json ? ["--json"] : []), ...extraArgs, "--patch", patchPath, `<prompt ${finalPrompt.length} chars>`],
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
