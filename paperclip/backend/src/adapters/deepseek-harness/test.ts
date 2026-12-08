import type {AdapterEnvironmentCheck, AdapterEnvironmentTestContext, AdapterEnvironmentTestResult,} from "../types.js";
import {asString, ensureCommandResolvable, ensurePathInEnv, parseObject} from "../utils.js";
import {resolveDshLaunch} from "./launch.js";

function summarize(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
    if (checks.some((c) => c.level === "error")) return "fail";
    if (checks.some((c) => c.level === "warn")) return "warn";
    return "pass";
}

export async function testEnvironment(
    ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
    const checks: AdapterEnvironmentCheck[] = [];
    const config = parseObject(ctx.config);
    const cwd = asString(config.cwd, process.cwd());

    const runtimeEnv = ensurePathInEnv({...process.env});
    try {
        const launch = resolveDshLaunch(config);
        await ensureCommandResolvable(launch.command, cwd, runtimeEnv);
        checks.push({
            code: "dsh_command_resolvable",
            level: "info",
            message: launch.sourceDirectory
                ? `DeepSeek Harness checkout is available: ${launch.sourceDirectory} (Node ${process.versions.node})`
                : `DeepSeek Harness CLI is executable: ${launch.command}`
        });
    } catch (error) {
        checks.push({
            code: "dsh_command_unresolvable",
            level: "error",
            message: error instanceof Error ? error.message : "DeepSeek Harness CLI is unavailable.",
            hint: "Set DSH_DIR or adapterConfig.dshDir to your deepseek-harness checkout, or set adapterConfig.command to an installed dsh executable.",
        });
    }

    const gatewayBaseUrl = asString(config.gatewayBaseUrl, process.env.PAPERCLIP_DSH_GATEWAY_URL ?? "");
    checks.push(gatewayBaseUrl ? {
        code: "dsh_gateway_configured", level: "info",
        message: "Gateway URL configured. Verify your personal credentials in Agents > Profile > Test.",
    } : {
        code: "dsh_gateway_unconfigured", level: "error",
        message: "No Kiro gateway URL configured.",
        hint: "Set gatewayBaseUrl or PAPERCLIP_DSH_GATEWAY_URL, then upload credentials in Agents > Profile.",
    });

    return {
        adapterType: ctx.adapterType,
        status: summarize(checks),
        checks,
        testedAt: new Date().toISOString(),
    };
}
