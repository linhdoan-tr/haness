import type { KnowledgeSummary } from "@/api/knowledge";

export const sections = [
  { label: "Overview", pages: [["overview", "Overview"]] },
  { label: "Library", pages: [["documents", "Documents"], ["spaces", "Knowledge Spaces"], ["sources", "Data Sources"]] },
  { label: "Search & Test", pages: [["explorer", "Knowledge Explorer"], ["playground", "Retrieval Playground"]] },
  { label: "Governance", pages: [["review", "Review & Approval"], ["access", "Access Control"], ["health", "Knowledge Health"], ["audit", "Audit Logs"]] },
  { label: "Operations", pages: [["pipeline", "Indexing Pipeline"], ["analytics", "Analytics & Evaluation"], ["integrations", "Integrations"], ["settings", "Settings"]] },
] as const;
export type HubPage = typeof sections[number]["pages"][number][0];
export function resolvePage(value: string | null): HubPage {
  return sections.flatMap(s => [...s.pages]).find(p => p[0] === value)?.[0] ?? "documents";
}
export function indexStatus(doc: KnowledgeSummary): string {
  if (["failed", "indexing", "pending"].includes(doc.ingest.status)) return doc.ingest.status;
  return doc.ingest.stale ? "stale" : doc.ingest.status;
}
export function summarize(docs: KnowledgeSummary[]) {
  return {
    total: docs.length,
    indexed: docs.filter(d => indexStatus(d) === "indexed").length,
    processing: docs.filter(d => ["pending", "indexing"].includes(indexStatus(d))).length,
    attention: docs.filter(d => ["failed", "stale"].includes(indexStatus(d))).length,
    chunks: docs.reduce((n, d) => n + d.ingest.chunkCount, 0),
  };
}
export function filterDocuments(docs: KnowledgeSummary[], query: string, status: string, tag: string, source: string) {
  const q = query.trim().toLocaleLowerCase();
  return docs.filter(d => (!q || [d.title, d.source, ...d.tags].join(" ").toLocaleLowerCase().includes(q))
    && (!status || indexStatus(d) === status) && (!tag || (tag === "__untagged__" ? d.tags.length === 0 : d.tags.includes(tag))) && (!source || d.source === source));
}
export function groupDocuments(docs: KnowledgeSummary[], by: "tag" | "source") {
  const groups = new Map<string, KnowledgeSummary[]>();
  for (const doc of docs) {
    for (const key of by === "source" ? [doc.source] : doc.tags.length ? [...new Set(doc.tags)] : ["Untagged"]) {
      const group = groups.get(key) ?? [];
      group.push(doc);
      groups.set(key, group);
    }
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}
export function downloadFile(name: string, contents: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

