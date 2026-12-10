import { describe, expect, it } from "vitest";
import { persistedGateFailure } from "./agent-task-outcome.js";
describe("durable quality-gate outcomes", () => {
  it("retains a failed reviewer verdict and its retry route across replay", () => {
    expect(persistedGateFailure({verification: {pass: false, score: 30, feedback: "Fix validation", issues: ["Missing check"], route: "dev"}})).toEqual({feedback: "Fix validation", issues: ["Missing check"], route: "dev"});
  });
  it("cannot reconstruct failed command evidence as a passing gate", () => {
    const command = {value: "run tests", exitCode: 9, stdout: "", stderr: "Assertion failed", startedAt: "", finishedAt: ""};
    expect(persistedGateFailure({evidence: {command}})?.issues).toEqual(["Assertion failed"]);
    expect(persistedGateFailure({evidence: {command: {...command, exitCode: 0}}})).toBeUndefined();
  });
});
