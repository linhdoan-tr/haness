import { afterEach, describe, expect, it, vi } from "vitest";
import { mintGatewayToken, verifyGatewayToken } from "./token.js";
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
describe("per-user Kiro gateway tokens", () => {
  it("separates users and rejects tampering", () => {
    vi.stubEnv("PAPERCLIP_KIRO_GATEWAY_SECRET", "test-only-secret");
    const a = mintGatewayToken("alice"), b = mintGatewayToken("bob");
    expect(verifyGatewayToken(a)?.userId).toBe("alice");
    expect(verifyGatewayToken(b)?.userId).toBe("bob");
    expect(verifyGatewayToken(a + "x")).toBeNull();
  });
  it("rejects a token at its expiry instant", () => {
    vi.stubEnv("PAPERCLIP_KIRO_GATEWAY_SECRET", "test-only-secret");
    vi.useFakeTimers();
    const token = mintGatewayToken("alice", 1);
    vi.advanceTimersByTime(1000);
    expect(verifyGatewayToken(token)).toBeNull();
  });
  it("fails when signing is not configured", () => {
    for (const key of ["PAPERCLIP_KIRO_GATEWAY_SECRET", "PAPERCLIP_TOOL_ACTION_SIGNING_SECRET", "BETTER_AUTH_SECRET"]) vi.stubEnv(key, "");
    expect(() => mintGatewayToken("alice")).toThrow("must be set");
  });
});
