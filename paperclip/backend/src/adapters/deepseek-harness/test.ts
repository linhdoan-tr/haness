import type {AdapterEnvironmentCheck, AdapterEnvironmentTestContext, AdapterEnvironmentTestResult,} from "../types.js";
import {asString, ensureCommandResolvable, ensurePathInEnv, parseObject} from "../utils.js";
import {discoverDshGatewayModels} from "./models.js";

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
    const command = asString(config.command, "dsh");
    const cwd = asString(config.cwd, process.cwd());

    const runtimeEnv = ensurePathInEnv({...process.env});
    try {
        await ensureCommandResolvable(command, cwd, runtimeEnv);
        checks.push({
            code: "dsh_command_resolvable",
            level: "info",
            message: `DeepSeek Harness CLI is executable: ${command}`
        });
    } catch {
        checks.push({
            code: "dsh_command_unresolvable",
            level: "error",
            message: `DeepSeek Harness CLI not found: ${command}`,
            hint: "Install dsh (npx @deepseek-ai/dsh) or set adapterConfig.command to its path.",
        });
    }

    const gatewayBaseUrl = asString(config.gatewayBaseUrl, process.env.PAPERCLIP_DSH_GATEWAY_URL ?? "");
    const gatewayApiKey = asString(config.gatewayApiKey, process.env.PAPERCLIP_DSH_GATEWAY_API_KEY ?? "");
    if (!gatewayBaseUrl || !gatewayApiKey) {
        checks.push({
            code: "dsh_gateway_unconfigured",
            level: "warn",
            message: "No kiro-gateway configured; dsh will fall back to its profile's own model route.",
            hint: "Set gatewayBaseUrl + gatewayApiKey (later: materialized per-user from Kiro credentials).",
        });
    } else {
        try {
            const models = await discoverDshGatewayModels(gatewayBaseUrl, gatewayApiKey);
            checks.push({
                code: "dsh_gateway_reachable",
                level: "info",
                message: `Gateway reachable; ${models.length} model(s) available${models.length ? `: ${models.slice(0, 6).map((m) => m.id).join(", ")}${models.length > 6 ? ", …" : ""}` : ""}.`,
            });
        } catch (err) {
            checks.push({
                code: "dsh_gateway_unreachable",
                level: "error",
                message: `Could not list models from the gateway: ${err instanceof Error ? err.message : String(err)}`,
            });
        }
    }

    return {
        adapterType: ctx.adapterType,
        status: summarize(checks),
        checks,
        testedAt: new Date().toISOString(),
    };
}
