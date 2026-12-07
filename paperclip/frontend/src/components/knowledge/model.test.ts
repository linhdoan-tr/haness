import { describe, expect, it } from "vitest";
import type { KnowledgeSummary } from "@/api/knowledge";
import { filterDocuments, groupDocuments, indexStatus, resolvePage, summarize } from "./model";
const doc = (patch: Partial<KnowledgeSummary> = {}): KnowledgeSummary => ({
  id: "one", title: "API Security", source: "manual", folderId: null, tags: ["Engineering", "Security"],
  createdAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-06T00:00:00Z",
  ingest: { status: "indexed", stale: false, chunkCount: 3, error: null, lastIndexedAt: null }, ...patch,
});
describe("Knowledge Hub document views", () => {
  it("keeps a failed or actively indexing revision visible instead of masking it as stale", () => {
    for (const status of ["failed", "indexing", "pending"]) {
      expect(indexStatus(doc({ ingest: { ...doc().ingest, status, stale: true } }))).toBe(status);
    }
    expect(indexStatus(doc({ ingest: { ...doc().ingest, stale: true } }))).toBe("stale");
  });
  it("applies every filter together and treats untagged as a real subset", () => {
    const docs = [doc(), doc({ id: "two", tags: [], source: "upload" })];
    expect(filterDocuments(docs, "security", "indexed", "Engineering", "manual").map(d => d.id)).toEqual(["one"]);
    expect(filterDocuments(docs, "security", "failed", "Engineering", "manual")).toEqual([]);
    expect(filterDocuments(docs, "", "", "__untagged__", "").map(d => d.id)).toEqual(["two"]);
    expect(filterDocuments(docs, " UPLOAD ", "", "", "").map(d => d.id)).toEqual(["two"]);
  });
  it("does not count a document twice when its tags repeat", () => {
    expect(groupDocuments([doc({ tags: ["Security", "Security"] }), doc({ id: "two", tags: [] })], "tag").map(([name, docs]) => [name, docs.length])).toEqual([["Security", 1], ["Untagged", 1]]);
  });
  it("calculates health from actual processing states over a large library", () => {
    const docs = Array.from({ length: 5000 }, (_, i) => doc({ id: String(i), ingest: { ...doc().ingest, status: ["indexed", "failed", "pending", "indexing", "stale"][i % 5] } }));
    expect(summarize(docs)).toEqual({ total: 5000, indexed: 1000, processing: 2000, attention: 2000, chunks: 15000 });
  });
  it("falls back safely for unknown links and handles an empty company", () => {
    expect(resolvePage("playground")).toBe("playground");
    expect(resolvePage("not-a-page")).toBe("documents");
    expect(summarize([])).toEqual({ total: 0, indexed: 0, processing: 0, attention: 0, chunks: 0 });
  });
});
