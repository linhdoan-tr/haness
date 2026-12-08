import { describe, expect, it } from "vitest";
import { taskBrief } from "./agent-task-brief.js";

describe("agent task brief", () => {
  it("passes input references and detailed deliverables to the executing agent", () => {
    const brief = taskBrief({ title: "Build export", type: "Feature", spec: {
      objective: "Export records", inputs: [{ kind: "Attachment", ref: "/api/assets/a/content", name: "sample.csv" }],
      outputs: ["Source code"], outputDescriptions: { "Source code": "Add a streaming CSV endpoint with UTF-8 headers." },
      command: "pnpm verify",
    } });
    expect(brief).toContain("sample.csv");
    expect(brief).toContain("/api/assets/a/content");
    expect(brief).toContain("Source code: Add a streaming CSV endpoint with UTF-8 headers.");
    expect(brief).toContain("pnpm verify");
  });
  it("accepts existing specs without output descriptions", () => {
    expect(taskBrief({ title: "Old task", type: "Feature", spec: { outputs: ["Test report"] } })).toContain("Test report");
  });
});
