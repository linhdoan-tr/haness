import { describe, it, expect } from "vitest";
import { discoverDshGatewayModels, gatewayModelsUrl, DshGatewayError } from "./models.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("deepseek-harness model discovery", () => {
  it("builds the models URL from a /v1 base", () => {
    expect(gatewayModelsUrl("http://127.0.0.1:8000/v1")).toBe("http://127.0.0.1:8000/v1/models");
    expect(gatewayModelsUrl("http://127.0.0.1:8000/v1/")).toBe("http://127.0.0.1:8000/v1/models");
    expect(gatewayModelsUrl("http://127.0.0.1:8000")).toBe("http://127.0.0.1:8000/v1/models");
  });

  it("maps the OpenAI model list and sorts by id", async () => {
    const fetchImpl = (async (url, init) => {
      expect(String(url)).toBe("http://gw/v1/models");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer secret");
      return jsonResponse({ object: "list", data: [{ id: "claude-sonnet-4" }, { id: "amazonq-dev" }] });
    }) as typeof fetch;
    const models = await discoverDshGatewayModels("http://gw/v1", "secret", fetchImpl);
    expect(models).toEqual([
      { id: "amazonq-dev", label: "amazonq-dev" },
      { id: "claude-sonnet-4", label: "claude-sonnet-4" },
    ]);
  });

  it("throws a clear error on unauthorized", async () => {
    const fetchImpl = (async () => jsonResponse({ error: "bad key" }, 401)) as typeof fetch;
    await expect(discoverDshGatewayModels("http://gw/v1", "x", fetchImpl)).rejects.toBeInstanceOf(DshGatewayError);
  });

  it("ignores malformed entries", async () => {
    const fetchImpl = (async () => jsonResponse({ data: [{ id: "ok" }, { name: "no-id" }, null, 5] })) as typeof fetch;
    const models = await discoverDshGatewayModels("http://gw/v1", "x", fetchImpl);
    expect(models).toEqual([{ id: "ok", label: "ok" }]);
  });
});
