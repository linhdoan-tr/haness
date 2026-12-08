import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterExecutionContext } from "../types.js";
import { verifyGatewayToken } from "../../services/kiro/token.js";

const { child, search } = vi.hoisted(() => ({ search: vi.fn(async () => ({ results: [{ title: "Runbook", snippet: "Knowledge evidence" }] })), child: vi.fn(async (..._args: unknown[]) => ({ exitCode: 0, signal: null, timedOut: false, stdout: "done", stderr: "" })) }));
vi.mock("@paperclipai/shared", () => ({ isBmadRole: () => false }));
vi.mock("@paperclipai/bmad-catalog", () => ({ getBmadPersona: vi.fn(), getBmadWorkspaceFiles: () => [] }));
vi.mock("../../services/rag/client.js", () => ({ ragClient: { search } }));
vi.mock("../utils.js", () => ({
  asBoolean: (v: unknown, fallback: boolean) => typeof v === "boolean" ? v : fallback,
  asNumber: (v: unknown, fallback: number) => typeof v === "number" ? v : fallback,
  asString: (v: unknown, fallback = "") => typeof v === "string" ? v : fallback,
  asStringArray: (v: unknown) => Array.isArray(v) ? v : [],
  buildPaperclipEnv: () => ({}), buildRuntimeToolsEnv: () => ({}),
  isForbiddenConfigEnvKey: (key: string) => key.startsWith("PAPERCLIP_"),
  isPaperclipRuntimeEnvKey: () => false,
  parseObject: (v: unknown) => v && typeof v === "object" ? v : {},
  renderTemplate: () => "implement task", runChildProcess: child,
}));
import { execute } from "./execute.js";
function context(userId?: string): AdapterExecutionContext {
  return {
    runId: "test", agent: { id: "agent", companyId: "company", name: "Dev", adapterType: "deepseek_harness", adapterConfig: {} },
    config: { gatewayBaseUrl: "http://gateway/v1", kiroUserId: "other-user", gatewayApiKey: "shared-key", env: { KIRO_GATEWAY_API_KEY: "injected-key" } },
    context: { responsibleUserId: userId }, runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    onLog: async () => {},
  } as AdapterExecutionContext;
}
afterEach(() => { vi.unstubAllEnvs(); child.mockClear(); });
describe("DeepSeek Harness profile selection", () => {
  it("uses the run owner and prevents config keys from replacing the token", async () => {
    vi.stubEnv("PAPERCLIP_KIRO_GATEWAY_SECRET", "test-signing-secret");
    await execute(context("alice"));
    const options = child.mock.calls[0] as unknown[];
    const env = (options[3] as { env: Record<string, string> }).env;
    expect(verifyGatewayToken(env.KIRO_GATEWAY_API_KEY)?.userId).toBe("alice");
    expect(env.PAPERCLIP_DSH_GATEWAY_API_KEY).toBe(env.KIRO_GATEWAY_API_KEY);
    expect(options[1]).toBe(process.execPath);
    expect(options[2]).toContain("--import");
    expect(options[2]).toContain("--patch");
  });
  it("does not launch with another user's configured profile when run identity is missing", async () => {
    await expect(execute(context())).rejects.toThrow("responsible Paperclip user");
    expect(child).not.toHaveBeenCalled();
  });
  it("preserves imported AGENTS.md instructions when RAG context is prepended", async () => {
    vi.stubEnv("PAPERCLIP_KIRO_GATEWAY_SECRET", "test-signing-secret");
    const dir = await mkdtemp(join(tmpdir(), "dsh-instructions-"));
    try {
      const file = join(dir, "AGENTS.md"); await writeFile(file, "Dedicated security reviewer instructions");
      const ctx = context("alice"); ctx.config.instructionsFilePath = file; ctx.config.knowledge = true;
      await execute(ctx);
      const args = child.mock.calls[0]![2] as string[];
      expect(args.at(-1)).toContain("Dedicated security reviewer instructions");
      expect(args.at(-1)).toContain("Knowledge evidence");
      expect(args.at(-1)).toContain("implement task");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it("does not launch a specialized agent with missing instructions", async () => {
    vi.stubEnv("PAPERCLIP_KIRO_GATEWAY_SECRET", "test-signing-secret");
    const ctx = context("alice"); ctx.config.instructionsFilePath = join(tmpdir(), "absent-agent-instructions", "AGENTS.md");
    await expect(execute(ctx)).rejects.toThrow(); expect(child).not.toHaveBeenCalled();
  });

});
