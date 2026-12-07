import { useMemo, useState } from "react";
import { Download, Plus, Search } from "lucide-react";
import type { KnowledgeSummary } from "@/api/knowledge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DocumentTable, Empty, Panel } from "./shared";
import { downloadFile, filterDocuments } from "./model";
import { usePersistedState } from "./usePersistedState";

export function Library({ docs, open, create, initialTag = "", initialSource = "" }: {
  docs: KnowledgeSummary[]; open: (id: string) => void; create: (importing: boolean) => void; initialTag?: string; initialSource?: string;
}) {
  // Typed filters persist across tab switches; tag/source stay driven by navigation.
  const [query, setQuery] = usePersistedState("library.query", "");
  const [status, setStatus] = usePersistedState("library.status", "");
  const [tag, setTag] = useState(initialTag);
  const [source, setSource] = useState(initialSource);
  const [page, setPage] = useState(0);
  const tags = useMemo(() => [...new Set(docs.flatMap(d => d.tags))].sort(), [docs]);
  const sources = useMemo(() => [...new Set(docs.map(d => d.source))].sort(), [docs]);
  const filtered = useMemo(() => filterDocuments(docs, query, status, tag, source), [docs, query, status, tag, source]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / 25) - 1));
  const resetPage = () => setPage(0);
  return <Panel title="Document library" description="Your company’s source of knowledge for agents and semantic search." action={<div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => downloadFile("knowledge-inventory.json", JSON.stringify(filtered, null, 2))} disabled={!filtered.length}><Download />Export inventory</Button></div>}>
    <div className="flex flex-wrap items-center gap-3 border-b p-4"><div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" /><Input aria-label="Filter documents" placeholder="Filter by name, tag or source…" value={query} className="pl-9" onChange={e => { setQuery(e.target.value); resetPage(); }} /></div>
      <select className="knowledge-select" aria-label="Index status" value={status} onChange={e => { setStatus(e.target.value); resetPage(); }}><option value="">All index states</option>{["indexed", "pending", "indexing", "stale", "failed"].map(s => <option key={s} value={s}>{s}</option>)}</select>
      <select className="knowledge-select" aria-label="Knowledge space" value={tag} onChange={e => { setTag(e.target.value); resetPage(); }}><option value="">All spaces / tags</option><option value="__untagged__">Untagged documents</option>{tags.map(t => <option key={t}>{t}</option>)}</select>
      <select className="knowledge-select" aria-label="Document source" value={source} onChange={e => { setSource(e.target.value); resetPage(); }}><option value="">All sources</option>{sources.map(s => <option key={s}>{s}</option>)}</select>
    </div>
    {docs.length ? <DocumentTable docs={filtered.slice(currentPage * 25, (currentPage + 1) * 25)} open={open} /> : <Empty><div className="space-y-3"><p>No knowledge yet. Add a document or import a text file to get started.</p><Button onClick={() => create(false)}><Plus />Create your first document</Button></div></Empty>}
    <div className="flex flex-wrap items-center justify-between gap-3 border-t p-3 text-xs text-muted-foreground"><span className="font-mono">{filtered.length} of {docs.length} documents</span><div className="flex items-center gap-2"><Button size="sm" variant="ghost" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button><span>Page {currentPage + 1} / {Math.max(1, Math.ceil(filtered.length / 25))}</span><Button size="sm" variant="ghost" disabled={(currentPage + 1) * 25 >= filtered.length} onClick={() => setPage(currentPage + 1)}>Next</Button></div></div>
  </Panel>;
}


