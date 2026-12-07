import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Database, Download, FileText, FolderOpen, Pencil, Plus, RefreshCw, ShieldCheck, Tags, Trash2 } from "lucide-react";
import { activityApi } from "@/api/activity";
import { knowledgeApi, type KnowledgeSummary } from "@/api/knowledge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Link } from "@/lib/router";
import { formatDateTime, formatNumber } from "@/lib/utils";
import { DocumentTable, Empty, Notice, Panel } from "./shared";
import { downloadFile, groupDocuments, indexStatus, summarize, type HubPage } from "./model";

export function Summary({ docs }: { docs: KnowledgeSummary[] }) {
  const summary = summarize(docs);
  return <div className="grid grid-cols-2 divide-x divide-border rounded-xl border bg-card xl:grid-cols-4">{[["Total documents", summary.total, FileText], ["Indexed", summary.indexed, Database], ["Processing", summary.processing, RefreshCw], ["Needs attention", summary.attention, ShieldCheck]].map(([label, count, Icon]) => {
    const MetricIcon = Icon as typeof FileText;
    return <div key={String(label)} className="flex items-center gap-3 p-4"><MetricIcon className="size-5 shrink-0 text-muted-foreground" /><div className="min-w-0"><p className="text-xs text-muted-foreground">{String(label)}</p><p className="font-mono text-2xl font-semibold tabular-nums">{formatNumber(count as number)}</p></div></div>;
  })}</div>;
}
function SpaceCard({ companyId, name, documents, filter, refresh }: { companyId: string; name: string; documents: KnowledgeSummary[]; filter: (value: string) => void; refresh: () => Promise<unknown> }) {
  const [mode, setMode] = useState<"idle" | "rename" | "confirmDelete">("idle");
  const [value, setValue] = useState(name);
  const stats = summarize(documents);
  const rename = useMutation({ mutationFn: (to: string) => knowledgeApi.renameSpace(companyId, name, to), onSuccess: async () => { setMode("idle"); await refresh(); } });
  const remove = useMutation({ mutationFn: () => knowledgeApi.deleteSpace(companyId, name), onSuccess: async () => { setMode("idle"); await refresh(); } });
  const error = rename.error ?? remove.error;
  return <Panel title={name} description={`${documents.length} document${documents.length === 1 ? "" : "s"}`}>
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-3 text-sm text-muted-foreground"><Tags className="size-5" /><span>{stats.indexed} indexed · {stats.chunks} chunks</span></div>
      {error && <p role="alert" className="text-xs text-destructive">{error.message}</p>}
      {mode === "rename" ? <div className="space-y-2">
        <Input aria-label={`New name for space ${name}`} value={value} onChange={e => setValue(e.target.value)} placeholder="Space name" onKeyDown={e => { if (e.key === "Enter" && value.trim() && value.trim() !== name) rename.mutate(value.trim()); }} />
        <p className="text-xs text-muted-foreground">Renaming onto an existing space merges them. Affected documents are re-indexed.</p>
        <div className="flex gap-2"><Button size="sm" disabled={rename.isPending || !value.trim() || value.trim() === name} onClick={() => rename.mutate(value.trim())}>{rename.isPending ? "Saving…" : "Save"}</Button><Button size="sm" variant="ghost" onClick={() => { setMode("idle"); setValue(name); }}>Cancel</Button></div>
      </div> : mode === "confirmDelete" ? <div className="space-y-2">
        <p className="text-xs text-muted-foreground">Remove “{name}” from {documents.length} document{documents.length === 1 ? "" : "s"}? The documents are kept and re-indexed without this space.</p>
        <div className="flex gap-2"><Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>{remove.isPending ? "Removing…" : "Remove space"}</Button><Button size="sm" variant="ghost" onClick={() => setMode("idle")}>Cancel</Button></div>
      </div> : <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => filter(name)}><FolderOpen />Browse</Button>
        <Button size="sm" variant="outline" onClick={() => { setValue(name); setMode("rename"); }}><Pencil />Rename</Button>
        <Button size="sm" variant="outline" onClick={() => setMode("confirmDelete")}><Trash2 />Delete</Button>
      </div>}
    </div>
  </Panel>;
}
function NewSpaceForm({ companyId, docs, refresh }: { companyId: string; docs: KnowledgeSummary[]; refresh: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const add = useMutation({ mutationFn: () => knowledgeApi.addSpace(companyId, name.trim(), [...selected]), onSuccess: async () => { setOpen(false); setName(""); setSelected(new Set()); await refresh(); } });
  if (!open) return <div><Button size="sm" variant="outline" onClick={() => setOpen(true)}><Plus />New space</Button></div>;
  const toggle = (id: string) => setSelected(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return <Panel title="New space" description="A space exists through its documents — pick at least one to tag.">
    <div className="space-y-3 p-4">
      {add.error && <p role="alert" className="text-xs text-destructive">{add.error.message}</p>}
      <Input aria-label="New space name" placeholder="Space name" value={name} onChange={e => setName(e.target.value)} />
      <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2">
        {docs.length ? docs.map(d => <label key={d.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={selected.has(d.id)} onChange={() => toggle(d.id)} /><span className="truncate">{d.title || "Untitled document"}</span></label>) : <p className="text-xs text-muted-foreground">Add documents first, then create a space from them.</p>}
      </div>
      <div className="flex gap-2"><Button size="sm" disabled={add.isPending || !name.trim() || selected.size === 0} onClick={() => add.mutate()}>{add.isPending ? "Creating…" : `Create space${selected.size ? ` (${selected.size})` : ""}`}</Button><Button size="sm" variant="ghost" onClick={() => { setOpen(false); setName(""); setSelected(new Set()); }}>Cancel</Button></div>
    </div>
  </Panel>;
}
export function GroupedLibrary({ docs, by, filter, companyId, refresh }: { docs: KnowledgeSummary[]; by: "tag" | "source"; filter: (value: string) => void; companyId?: string; refresh?: () => Promise<unknown> }) {
  const groups = groupDocuments(docs, by);
  const manageable = by === "tag" && !!companyId && !!refresh;
  return <div className="space-y-4"><Notice>{by === "tag" ? "Knowledge spaces group documents by their existing tags. Create a space from documents, rename to reorganize or merge spaces, or delete to remove a tag from its documents (the documents are kept)." : "These are the actual source labels recorded on documents. Automatic sync connectors are not configured through this library."}</Notice>
    {manageable && <NewSpaceForm companyId={companyId!} docs={docs} refresh={refresh!} />}
    {groups.length ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{groups.map(([name, documents]) => (manageable && name !== "Untagged")
      ? <SpaceCard key={name} companyId={companyId!} name={name} documents={documents} filter={filter} refresh={refresh!} />
      : <Panel key={name} title={name} description={`${documents.length} documents`}><div className="space-y-4 p-4"><div className="flex items-center gap-3 text-sm text-muted-foreground">{by === "tag" ? <Tags className="size-5" /> : <Database className="size-5" />}<span>{summarize(documents).indexed} indexed · {summarize(documents).chunks} chunks</span></div><Button size="sm" variant="outline" onClick={() => filter(name)}><FolderOpen />Browse documents</Button></div></Panel>)}</div> : <Empty>Add documents to see your knowledge {by === "tag" ? "spaces" : "sources"}.</Empty>}
  </div>;
}
export function Audit({ companyId }: { companyId: string }) {
  const [query, setQuery] = useState("");
  const logs = useQuery({ queryKey: ["knowledge", companyId, "audit"], queryFn: () => activityApi.list(companyId, { entityType: "knowledge_document", limit: 100 }) });
  const filtered = (logs.data ?? []).filter(log => `${log.actorId} ${log.action} ${log.entityId}`.toLowerCase().includes(query.toLowerCase()));
  return <Panel title="Knowledge audit events" description="Latest 100 recorded document mutations. Earlier activity may predate audit logging." action={<div className="flex gap-2"><Button size="sm" variant="outline" disabled={!filtered.length} onClick={() => downloadFile("knowledge-audit.json", JSON.stringify(filtered, null, 2))}><Download />Export</Button><Button size="sm" variant="outline" disabled={logs.isFetching} onClick={() => void logs.refetch()}><RefreshCw />Refresh</Button></div>}><div className="p-4"><Input aria-label="Filter audit events" placeholder="Filter by actor, action or document…" value={query} onChange={e => setQuery(e.target.value)} /></div>{logs.error ? <p role="alert" className="p-4 text-sm text-destructive">{logs.error.message}</p> : logs.isPending ? <p role="status" className="p-4">Loading audit events…</p> : filtered.length ? <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="bg-muted/40"><tr>{["Time", "Actor", "Action", "Document"].map(h => <th key={h} className="p-3" scope="col">{h}</th>)}</tr></thead><tbody>{filtered.map(log => <tr key={log.id} className="border-t"><td className="whitespace-nowrap p-3 font-mono">{formatDateTime(log.createdAt)}</td><td className="p-3 font-mono">{log.actorId}</td><td className="p-3">{log.action}</td><td className="p-3 font-mono">{log.entityId}</td></tr>)}</tbody></table></div> : <Empty>No matching audit events.</Empty>}</Panel>;
}
export function Pipeline({ companyId, docs, open, refresh }: { companyId: string; docs: KnowledgeSummary[]; open: (id: string) => void; refresh: () => Promise<unknown> }) {
  const retry = useMutation({ mutationFn: (id: string) => knowledgeApi.reindex(companyId, id), onSuccess: refresh });
  return <div className="space-y-4"><Notice>Document indexing is delegated to the RAG service. Refresh to read its latest persisted state; extraction-stage percentages and job history are not exposed by this API.</Notice>{retry.error && <p role="alert" className="text-sm text-destructive">{retry.error.message}</p>}<Panel title="Document indexing" description="Pending → Indexing → Indexed / Failed" action={<Button size="sm" variant="outline" onClick={() => void refresh()}><RefreshCw />Refresh status</Button>}><DocumentTable docs={docs} open={open} action={doc => <Button size="sm" variant="outline" disabled={retry.isPending || ["pending", "indexing"].includes(indexStatus(doc))} onClick={() => retry.mutate(doc.id)}><RefreshCw />{indexStatus(doc) === "failed" ? "Retry" : "Reindex"}</Button>} /></Panel></div>;
}
export function OperationalInfo({ page, companyId }: { page: HubPage; companyId: string }) {
  const endpoint = `/api/companies/${companyId}/knowledge`;
  if (page === "review") return <Panel title="Review & approval" description="Document approval workflow"><div className="space-y-4 p-4"><Notice>The current knowledge API indexes documents as soon as they are saved. It does not provide draft, review, publish or archive states. Approval gates must be implemented on the server before this library can enforce publication reviews.</Notice><p className="text-sm text-muted-foreground">Index status describes processing only. An indexed document has not necessarily been reviewed or approved.</p></div></Panel>;
  if (page === "access") return <Panel title="Company access boundary" description="Knowledge is isolated by company."><div className="space-y-4 p-4"><Notice>Document routes enforce company access; retrieval uses a token scoped to the selected company. Per-document roles and confidentiality labels are not supported by the current API.</Notice><Button asChild variant="outline"><Link to="/company/settings/members">Manage company members</Link></Button></div></Panel>;
  if (page === "integrations") return <Panel title="Knowledge API" description="Use the existing authenticated API from tools and agent integrations."><div className="space-y-4 p-4"><Notice>Use the normal Paperclip authentication mechanism. Integration-specific credentials and connector setup belong in Apps.</Notice><pre className="overflow-auto rounded-lg bg-muted p-4 font-mono text-xs leading-relaxed">{`POST ${endpoint}/search\nContent-Type: application/json\n\n${JSON.stringify({ query: "your question", topK: 8 }, null, 2)}`}</pre><Button asChild variant="outline"><Link to="/apps">Open Apps</Link></Button></div></Panel>;
  return <Panel title="Knowledge service configuration" description="Server-managed infrastructure"><div className="space-y-4 p-4"><dl className="grid gap-4 text-sm sm:grid-cols-2"><dt className="text-muted-foreground">Document storage</dt><dd>Company-scoped PostgreSQL library</dd><dt className="text-muted-foreground">Ingestion</dt><dd>Automatic after create or update</dd><dt className="text-muted-foreground">RAG connection</dt><dd className="font-mono">RAG_SERVICE_URL</dd><dt className="text-muted-foreground">Default retrieval count</dt><dd className="font-mono">8 results in Knowledge Explorer</dd></dl><Notice>Infrastructure settings are controlled by the server environment. This screen does not override the RAG endpoint, embedding model or vector store. Configure those in the RAG service deployment.</Notice></div></Panel>;
}
