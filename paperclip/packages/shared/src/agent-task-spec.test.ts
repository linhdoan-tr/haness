import { describe, expect, it } from "vitest";
import { agentTaskSpecSchema } from "./agent-tasks.js";
describe("agent task input and output details", () => {
  it("round trips attachment names and output requirements", () => {
    const spec = { inputs: [{ kind: "Attachment", ref: "/api/assets/a/content", name: "requirements.pdf" }], outputs: ["Technical design"], outputDescriptions: { "Technical design": "Include API contracts and data flow." } };
    expect(agentTaskSpecSchema.parse(spec)).toMatchObject(spec);
  });
  it("preserves compatibility with existing task specs", () => {
    expect(agentTaskSpecSchema.parse({ outputs: ["Source code"] }).outputs).toEqual(["Source code"]);
  });
  it("bounds agent-facing output instructions", () => {
    expect(agentTaskSpecSchema.safeParse({ outputDescriptions: { "Source code": "x".repeat(4001) } }).success).toBe(false);
  });
});
