import { describe, expect, it, vi } from "vitest";
import {
  compactTranscript,
  debateConfig,
  orchestrateDebate,
  parseHandoffArtifacts,
  renderHandoffArtifacts,
  transcriptCompactionOptions,
} from "./agent-task-context.js";

describe("transcriptCompactionOptions", () => {
  it("is disabled by default and reads env overrides", () => {
    expect(transcriptCompactionOptions({})).toEqual({ maxChars: 0, keepRecent: 3 });
    expect(transcriptCompactionOptions({ PAPERCLIP_TASK_TRANSCRIPT_MAXCHARS: "0" }).maxChars).toBe(0);
    expect(transcriptCompactionOptions({ PAPERCLIP_TASK_TRANSCRIPT_MAXCHARS: "-5" }).maxChars).toBe(0);
    expect(
      transcriptCompactionOptions({ PAPERCLIP_TASK_TRANSCRIPT_MAXCHARS: "5000", PAPERCLIP_TASK_TRANSCRIPT_KEEP_RECENT: "2" }),
    ).toEqual({ maxChars: 5000, keepRecent: 2 });
  });
});

describe("compactTranscript", () => {
  const entries = [
    `### Analyst\n${"a".repeat(500)}`,
    `### PM\n${"b".repeat(500)}`,
    `### Architect\n${"c".repeat(500)}`,
    `### Dev\n${"d".repeat(500)}`,
  ];

  it("returns the input unchanged when compaction is off", () => {
    expect(compactTranscript(entries, { maxChars: 0, keepRecent: 2 })).toBe(entries);
  });

  it("returns the input unchanged when already under budget", () => {
    expect(compactTranscript(entries, { maxChars: 100_000, keepRecent: 2 })).toBe(entries);
  });

  it("keeps recent entries verbatim and condenses older ones without dropping headers", () => {
    const out = compactTranscript(entries, { maxChars: 1500, keepRecent: 2 });
    // One condensed block + the 2 most-recent verbatim entries.
    expect(out).toHaveLength(3);
    expect(out[1]).toBe(entries[2]); // Architect kept verbatim
    expect(out[2]).toBe(entries[3]); // Dev kept verbatim
    expect(out[0]).toContain("condensed to fit context");
    expect(out[0]).toContain("full output retained in run history");
    // Older headers survive in the summary.
    expect(out[0]).toContain("Analyst");
    expect(out[0]).toContain("PM");
    // The joined result is meaningfully smaller than the original.
    expect(out.join("\n").length).toBeLessThan(entries.join("\n").length);
  });

  it("never throws on empty input", () => {
    expect(compactTranscript([], { maxChars: 10, keepRecent: 2 })).toEqual([]);
  });
});

describe("parseHandoffArtifacts", () => {
  it("returns empty when there is no handoff block", () => {
    expect(parseHandoffArtifacts("just prose, no fence")).toEqual({});
    expect(parseHandoffArtifacts("")).toEqual({});
  });

  it("parses a JSON handoff block", () => {
    const text = "prose\n```paperclip:handoff\n{\"decision\":\"ship it\",\"owner\":\"dev\"}\n```\nmore";
    expect(parseHandoffArtifacts(text)).toEqual({ decision: "ship it", owner: "dev" });
  });

  it("serialises non-string JSON values", () => {
    const text = "```paperclip:handoff\n{\"count\":3,\"flags\":[\"a\",\"b\"]}\n```";
    expect(parseHandoffArtifacts(text)).toEqual({ count: "3", flags: "[\"a\",\"b\"]" });
  });

  it("falls back to key: value lines when the block is not JSON", () => {
    const text = "```paperclip:handoff\napi: /v1/users\nauth: bearer token\n```";
    expect(parseHandoffArtifacts(text)).toEqual({ api: "/v1/users", auth: "bearer token" });
  });

  it("bounds the number of keys", () => {
    const pairs = Array.from({ length: 40 }, (_, i) => `k${i}: v${i}`).join("\n");
    const out = parseHandoffArtifacts(`\`\`\`paperclip:handoff\n${pairs}\n\`\`\``);
    expect(Object.keys(out).length).toBeLessThanOrEqual(20);
  });
});

describe("renderHandoffArtifacts", () => {
  it("is empty for no artifacts", () => {
    expect(renderHandoffArtifacts(undefined)).toBe("");
    expect(renderHandoffArtifacts({})).toBe("");
  });

  it("renders each artifact under its key", () => {
    const out = renderHandoffArtifacts({ decision: "ship", api: "/v1" });
    expect(out).toContain("Accepted handoff artifacts");
    expect(out).toContain("#### decision\nship");
    expect(out).toContain("#### api\n/v1");
  });
});

describe("debateConfig", () => {
  it("is null without an opponent role", () => {
    expect(debateConfig({ debate: undefined })).toBeNull();
    expect(debateConfig({ debate: { opponentRole: "  ", rounds: 2 } })).toBeNull();
  });

  it("clamps rounds into [1,6]", () => {
    expect(debateConfig({ debate: { opponentRole: "Architect", rounds: 99 } })).toEqual({ opponentRole: "Architect", rounds: 6 });
    expect(debateConfig({ debate: { opponentRole: "Architect", rounds: 0 } })).toEqual({ opponentRole: "Architect", rounds: 1 });
  });
});

describe("orchestrateDebate", () => {
  it("runs rounds*2 + 1 turns and resolves into a handoff-bearing decision", async () => {
    const speak = vi
      .fn()
      .mockImplementation(async ({ side }: { side: string }) => (side === "consolidate" ? "FINAL: use Postgres" : `arg (${side})`));
    const { output, turns } = await orchestrateDebate({
      topic: "Pick a datastore",
      primaryRole: "DEV",
      opponentRole: "Architect",
      rounds: 2,
      speak,
    });
    expect(speak).toHaveBeenCalledTimes(2 * 2 + 1);
    expect(turns).toHaveLength(5);
    expect(turns.at(-1)!.side).toBe("consolidate");
    expect(output).toContain("Debate decision (DEV ⇄ Architect)");
    expect(output).toContain("FINAL: use Postgres");
    // The decision is emitted as a handoff artifact the runtime will pick up.
    expect(parseHandoffArtifacts(output).debate_decision).toContain("FINAL: use Postgres");
  });

  it("clamps rounds and always runs at least one", async () => {
    const speak = vi.fn().mockResolvedValue("x");
    await orchestrateDebate({ topic: "t", primaryRole: "A", opponentRole: "B", rounds: 0, speak });
    expect(speak).toHaveBeenCalledTimes(2 * 1 + 1);
  });
});
