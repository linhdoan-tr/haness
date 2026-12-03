import { describe, it, expect, beforeAll } from "vitest";
import { mintGatewayToken, verifyGatewayToken } from "./token.js";

beforeAll(() => {
  process.env.PAPERCLIP_KIRO_GATEWAY_SECRET = "test-gateway-secret";
});

describe("kiro gateway token", () => {
  it("round-trips a user id", () => {
    const token = mintGatewayToken("user-123");
    const claims = verifyGatewayToken(token);
    expect(claims?.userId).toBe("user-123");
    expect(claims?.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("rejects a tampered payload", () => {
    const token = mintGatewayToken("user-123");
    const [, sig] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ userId: "attacker", exp: 9999999999 })).toString("base64url")}.${sig}`;
    expect(verifyGatewayToken(forged)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = mintGatewayToken("user-123", -10);
    expect(verifyGatewayToken(token)).toBeNull();
  });

  it("rejects malformed input", () => {
    expect(verifyGatewayToken("not-a-token")).toBeNull();
    expect(verifyGatewayToken("a.b.c")).toBeNull();
    expect(verifyGatewayToken("")).toBeNull();
  });

  it("does not verify under a different secret", () => {
    const token = mintGatewayToken("user-123");
    process.env.PAPERCLIP_KIRO_GATEWAY_SECRET = "other-secret";
    expect(verifyGatewayToken(token)).toBeNull();
    process.env.PAPERCLIP_KIRO_GATEWAY_SECRET = "test-gateway-secret";
  });
});
