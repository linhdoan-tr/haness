import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveDshLaunch } from "./launch.js";
import { afterEach, describe, expect, it, vi } from "vitest";
const { probe } = vi.hoisted(() => ({ probe: vi.fn(async (command: string) => {
  if (command === "dsh") throw new Error("not in PATH");
}) }));
vi.mock("../utils.js", () => ({
  asString: (v: unknown, fallback: string) => typeof v === "string" ? v : fallback,
  parseObject: (v: unknown) => v ?? {}, ensurePathInEnv: (env: unknown) => env,
  ensureCommandResolvable: probe,
}));
import { testEnvironment } from "./test.js";
const fixtures: string[] = [];
afterEach(() => { probe.mockClear(); vi.unstubAllEnvs(); for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true }); });
describe("DSH checkout environment probe", () => {
  it("finds the sibling checkout when dsh is not installed globally", async () => {
    vi.stubEnv("DSH_DIR", "");
    const result = await testEnvironment({ companyId: "company", adapterType: "deepseek_harness", config: { gatewayBaseUrl: "http://localhost:8000/v1" } });
    expect(result.checks.find(check => check.code === "dsh_command_resolvable")?.level).toBe("info");
    expect(result.status).toBe("pass");
    expect(probe).toHaveBeenCalledWith(process.execPath, expect.any(String), expect.any(Object));
  });
});

describe("DSH launch configuration", () => {
  it("keeps an explicit executable instead of replacing it with a checkout", () => {
    vi.stubEnv("DSH_DIR", "missing-checkout");
    expect(resolveDshLaunch({ command: "C:/tools/dsh.exe" })).toEqual({ command: "C:/tools/dsh.exe", prefixArgs: [] });
  });
  it("reports a configured invalid checkout instead of silently using another installation", () => {
    expect(() => resolveDshLaunch({ dshDir: "missing-checkout" })).toThrow("must point to a checkout");
  });
  it("resolves the checkout loader to a file URL independent of execution cwd", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh launch ")); fixtures.push(dir);
    mkdirSync(join(dir, "apps/cli/src"), { recursive: true });
    writeFileSync(join(dir, "apps/cli/src/bin.ts"), "");
    mkdirSync(join(dir, "node_modules/tsx"), { recursive: true });
    writeFileSync(join(dir, "node_modules/tsx/package.json"), JSON.stringify({ exports: { "./esm": "./loader.mjs" } }));
    writeFileSync(join(dir, "node_modules/tsx/loader.mjs"), "");
    const result = resolveDshLaunch({ dshDir: dir });
    expect(result.command).toBe(process.execPath);
    expect(result.prefixArgs).toEqual(["--import", pathToFileURL(join(dir, "node_modules/tsx/loader.mjs")).href, join(dir, "apps/cli/src/bin.ts")]);
  });
  it("reports missing checkout dependencies before spawning the agent", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-no-deps-")); fixtures.push(dir);
    mkdirSync(join(dir, "apps/cli/src"), { recursive: true });
    writeFileSync(join(dir, "apps/cli/src/bin.ts"), "");
    expect(() => resolveDshLaunch({ dshDir: dir })).toThrow("tsx/esm is unavailable");
  });
});
