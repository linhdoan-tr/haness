import type {ServerAdapterModule} from "../types.js";
import {execute} from "./execute.js";
import {testEnvironment} from "./test.js";
import {listDeepseekHarnessModels} from "./models.js";

export const DEEPSEEK_HARNESS_ADAPTER_TYPE = "deepseek_harness";

/**
 * DeepSeek Harness (dsh) as a Paperclip agent runtime.
 *
 * Paperclip spawns `dsh --profile headless` for each run; dsh routes its model
 * calls to an OpenAI/Anthropic-compatible gateway (kiro-gateway → Kiro). Models
 * are discovered dynamically from the gateway's `/v1/models` (no static list),
 * so each user's configured gateway surfaces its own Kiro catalog.
 */
export const deepseekHarnessAdapter: ServerAdapterModule = {
    type: DEEPSEEK_HARNESS_ADAPTER_TYPE,
    runtimeToolDelivery: "environment",
    execute,
    testEnvironment,
    // Dynamic: the catalog comes from the configured gateway, never hardcoded.
    models: [],
    listModels: listDeepseekHarnessModels,
    refreshModels: listDeepseekHarnessModels,
    supportsLocalAgentJwt: false,
    supportsInstructionsBundle: true,
    instructionsPathKey: "instructionsFilePath",
    requiresMaterializedRuntimeSkills: false,
    getRuntimeCommandSpec: (config) => {
        const command = typeof config.command === "string" && config.command.trim() ? config.command.trim() : "dsh";
        return {command, detectCommand: command, installCommand: null};
    },
    agentConfigurationDoc: `# deepseek_harness agent configuration

Adapter: deepseek_harness (DeepSeek Harness)

Use when:
- You want Paperclip to run the DeepSeek Harness (dsh) agent locally, one task per run
- dsh should route model calls to a kiro-gateway (→ Kiro), with models discovered from the gateway

Don't use when:
- dsh is not installed on the machine that runs Paperclip
- You need remote/sandbox execution (M1 is local-only)

Core fields:
- command (string, optional): dsh executable. Default "dsh".
- promptTemplate (string, optional): task prompt template. Default "{{context.paperclipTaskMarkdown}}" (the run's task rendered by Paperclip).
- model (string, optional): recorded on the run; the effective catalog is discovered from the gateway.
- gatewayBaseUrl (string, optional): OpenAI-compatible base URL of the kiro-gateway (e.g. http://127.0.0.1:8000/v1). Falls back to env PAPERCLIP_DSH_GATEWAY_URL.
- kiroUserId (string, optional): the Paperclip user whose Kiro profile this agent runs as. When set (or when the run carries a responsible user), a per-user tenant token is minted and sent to the gateway, which resolves that user's Kiro credentials. Many agents can run different users' profiles against one always-on gateway.
- gatewayApiKey (string, optional): a static shared gateway key, used only when no kiroUserId is resolved. Falls back to env PAPERCLIP_DSH_GATEWAY_API_KEY.
- gatewayApiKeyEnv (string, optional): env var name dsh's pi-ai route reads the key from. Default "KIRO_GATEWAY_API_KEY".
- json (boolean, optional): pass --json to stream newline-delimited events.
- knowledge (boolean, optional): when true, retrieve company knowledge relevant to the task from the rag-service and prepend it to the prompt (RAG). Best-effort; a retrieval failure never breaks the run.
- knowledgeTopK (number, optional): how many knowledge snippets to inject. Default 5.
- cwd (string, optional): working directory. Defaults to the per-run execution workspace Paperclip prepares (an isolated/sandboxed dir, or a project worktree with the agent's repos); only set this to force a fixed directory.
- extraArgs (string[], optional): extra dsh CLI args.
- env (object, optional): KEY=VALUE environment variables.

Operational fields:
- timeoutSec (number, optional): run timeout in seconds.
- graceSec (number, optional): SIGTERM grace period in seconds.

Notes:
- The task prompt is passed as the positional argument to \`dsh --profile headless\`.
- Each run gets a disposable DSH_HOME so many users'/runs' profiles stay isolated.
- Model discovery: paperclip and dsh both read \`GET {gatewayBaseUrl}/models\`.
`,
    getConfigSchema: () => ({
        fields: [
            {key: "command", label: "dsh command", type: "text", default: "dsh"},
            {
                key: "cwd",
                label: "Working directory (override)",
                type: "text",
                default: "",
                placeholder: "Defaults to the run's prepared workspace"
            },
            {
                key: "gatewayBaseUrl",
                label: "Gateway base URL",
                type: "text",
                default: "",
                placeholder: "http://127.0.0.1:8000/v1"
            },
            {key: "kiroUserId", label: "Kiro user (profile)", type: "text", default: ""},
            {key: "gatewayApiKey", label: "Gateway API key (static fallback)", type: "text", default: ""},
            {key: "model", label: "Model", type: "text", default: ""},
            {key: "promptTemplate", label: "Prompt template", type: "text", default: "{{context.paperclipTaskMarkdown}}"},
            {key: "json", label: "Stream JSON events", type: "toggle", default: false},
            {key: "knowledge", label: "Inject company knowledge (RAG)", type: "toggle", default: false},
            {key: "knowledgeTopK", label: "Knowledge snippets", type: "number", default: 5},
            {key: "timeoutSec", label: "Timeout (seconds)", type: "number", default: 0},
        ],
    }),
};
