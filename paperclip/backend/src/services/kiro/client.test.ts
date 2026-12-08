import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyKiroCredentials } from "./client.js";
afterEach(() => vi.unstubAllGlobals());
describe("Kiro credential verification", () => {
  it("uses OIDC when the uploaded credential file supplies a client pair", async () => {
    const request = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify({ accessToken: "fresh" })));
    vi.stubGlobal("fetch", request);
    await verifyKiroCredentials({ refreshToken: "auth-refresh", region: "us-east-1" }, { clientId: "id", clientSecret: "secret" });
    expect(request.mock.calls[0]?.[0]).toBe("https://oidc.us-east-1.amazonaws.com/token");
  });
  it("uses desktop refresh without an OIDC client pair", async () => {
    const request = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify({ accessToken: "fresh" })));
    vi.stubGlobal("fetch", request);
    await verifyKiroCredentials({ refreshToken: "auth-refresh" }, null);
    expect(request.mock.calls[0]?.[0]).toBe("https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken");
  });
});
