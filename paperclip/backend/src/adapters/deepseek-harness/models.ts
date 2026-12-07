/**
 * Model discovery for the DeepSeek Harness adapter.
 *
 * DeepSeek Harness (dsh) does not host models itself — it routes to an
 * OpenAI/Anthropic-compatible endpoint (here, kiro-gateway, which proxies to
 * Kiro). The available models are therefore dynamic and per-account: they are
 * read from the gateway's `GET /v1/models` endpoint, exactly the way dsh's own
 * pi-ai layer discovers them. Paperclip lists the same catalog so the agent's
 * model picker reflects what the configured gateway actually offers.
 */

export interface AdapterModel {
    id: string;
    label: string;
}

export class DshGatewayError extends Error {
    status: number;

    constructor(message: string, status: number) {
        super(message);
        this.name = "DshGatewayError";
        this.status = status;
    }
}

/** Build the OpenAI-compatible models URL from a route base URL. */
export function gatewayModelsUrl(baseUrl: string): string {
    const base = baseUrl.trim().replace(/\/+$/, "");
    // pi-ai (openai-completions) discovery hits `${baseURL}/models`, expecting the
    // base to already include /v1. Accept either form.
    return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
}

type FetchLike = typeof fetch;

/**
 * Fetch the model catalog from the gateway (OpenAI `/v1/models` shape).
 * `apiKey` is the gateway's PROXY_API_KEY. Returns [{id,label}] sorted by id.
 */
export async function discoverDshGatewayModels(
    baseUrl: string,
    apiKey: string,
    fetchImpl: FetchLike = fetch,
): Promise<AdapterModel[]> {
    const url = gatewayModelsUrl(baseUrl);
    let res: Response;
    try {
        res = await fetchImpl(url, {
            headers: {Authorization: `Bearer ${apiKey}`, Accept: "application/json"},
        });
    } catch (err) {
        throw new DshGatewayError(
            `Could not reach the gateway at ${url}: ${err instanceof Error ? err.message : String(err)}`,
            0,
        );
    }
    if (!res.ok) {
        throw new DshGatewayError(
            res.status === 401 || res.status === 403
                ? "The gateway rejected the API key (unauthorized)."
                : `The gateway model listing failed (${res.status}).`,
            res.status,
        );
    }
    const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
    const data = Array.isArray(body?.data) ? body!.data : [];
    const models: AdapterModel[] = [];
    for (const entry of data) {
        const id = entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined;
        if (typeof id === "string" && id.trim()) models.push({id: id.trim(), label: id.trim()});
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The gateway coordinates used for config-time model discovery. In M1 these come
 * from the environment; later they are materialized per-user per-run from the
 * stored Kiro credentials (kiro_user_connections) + the ephemeral gateway.
 */
export function gatewayConfigFromEnv(env: NodeJS.ProcessEnv = process.env): { baseUrl: string; apiKey: string } | null {
    const baseUrl = env.PAPERCLIP_DSH_GATEWAY_URL?.trim();
    const apiKey = env.PAPERCLIP_DSH_GATEWAY_API_KEY?.trim();
    if (!baseUrl || !apiKey) return null;
    return {baseUrl, apiKey};
}

/** listModels() for the adapter: dynamic from the gateway, or [] when unset. */
export async function listDeepseekHarnessModels(): Promise<AdapterModel[]> {
    const gw = gatewayConfigFromEnv();
    if (!gw) return [];
    try {
        return await discoverDshGatewayModels(gw.baseUrl, gw.apiKey);
    } catch {
        return [];
    }
}
