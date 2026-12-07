import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, LayoutDashboard, Library as LibraryIcon, RefreshCw, Search, ShieldCheck, Settings } from "lucide-react";
import { knowledgeApi } from "@/api/knowledge";
import { Button } from "@/components/ui/button";
import { useSearchParams } from "@/lib/router";
import { formatNumber } from "@/lib/utils";
import { Library } from "./Library";
import { DocumentDialog } from "./DocumentDialog";
import { Retrieval } from "./Retrieval";
import { Audit, GroupedLibrary, OperationalInfo, Pipeline, Summary } from "./Panels";
import { DocumentTable, Notice, Panel } from "./shared";
import { downloadFile, indexStatus, resolvePage, sections, summarize, type HubPage } from "./model";

const icons = [LayoutDashboard, LibraryIcon, Search, ShieldCheck, Settings];
export function KnowledgeHub({ companyId }: { companyId: string }) {
  const [params, setParams] = useSearchParams();
  const page = resolvePage(params.get("view"));
  const group = sections.find(s => s.pages.some(p => p[0] === page))!;
  const title = group.pages.find(p => p[0] === page)![1];
  const docsQuery = useQuery({
    queryKey: ["knowledge", companyId, "documents"],
    queryFn: () => knowledgeApi.list(companyId),
    // While any document is still being ingested, poll so the UI advances from
    // Pending/Indexing to Indexed (or Failed) on its own, without a manual refresh.
    refetchInterval: (query) => ((query.state.data?.documents ?? []).some(d => d.ingest.status === "pending" || d.ingest.status === "indexing") ? 2000 : false),
  });
  const docs = docsQuery.data?.documents ?? [];
  const summary = useMemo(() => summarize(docs), [docs]);
  const [editor, setEditor] = useState<{ id: string | null; importing: boolean } | null>(null);
  const refresh = async () => { await docsQuery.refetch({ throwOnError: true }); };
  const open = (id: string) => setEditor({ id, importing: false });
  const navigate = (next: HubPage, tag?: string, source?: string) => {
    const updated = new URLSearchParams(params);
    updated.set("view", next);
    updated.delete("tag"); updated.delete("source");
    if (tag) updated.set("tag", tag);
    if (source) updated.set("source", source);
    setParams(updated);
  };
  const attention = useMemo(() => docs.filter(d => ["failed", "stale"].includes(indexStatus(d))), [docs]);
  const exportReport = () => downloadFile("knowledge-report.json", JSON.stringify({ generatedAt: new Date().toISOString(), companyId, summary, documents: docs }, null, 2));
  return <div className="knowledge-hub min-w-0 space-y-5 p-4 md:p-6">
    <header className="space-y-5">
      <nav aria-label="Knowledge management sections" className="flex gap-2 overflow-x-auto border-b">{sections.map((section, i) => {
        const Icon = icons[i]; const active = section === group;
        return <Button key={section.label} variant="ghost" className={`shrink-0 rounded-none border-b-2 px-3 py-3 ${active ? "border-b-primary text-primary" : "border-transparent text-muted-foreground"}`} aria-current={active ? "page" : undefined} onClick={() => navigate(section.pages[0][0])}><Icon className="size-4" />{section.label}{section.label === "Operations" && summary.attention > 0 && <span className="rounded-full bg-muted px-2 font-mono text-xs">{summary.attention}</span>}</Button>;
      })}</nav>
      {group.pages.length > 1 && <nav aria-label={`${group.label} pages`} className="flex gap-2 overflow-x-auto">{group.pages.map(([key, label]) => <Button key={key} size="sm" variant={key === page ? "secondary" : "ghost"} aria-current={key === page ? "page" : undefined} onClick={() => navigate(key)}>{label}</Button>)}</nav>}
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="space-y-1"><h2 className="text-xl font-semibold">{title}</h2><p className="text-xs text-muted-foreground">{page === "documents" ? "Curate source documents and keep your knowledge index up to date." : page === "overview" ? "A live view of your company’s knowledge library." : "Company-scoped knowledge and retrieval."}</p></div>{page === "documents" && <div className="flex gap-2"><Button size="sm" variant="outline" disabled={docsQuery.isFetching} onClick={() => void refresh()}><RefreshCw className={docsQuery.isFetching ? "animate-spin" : ""} />Refresh</Button><Button size="sm" variant="outline" onClick={() => setEditor({ id: null, importing: true })}>Import</Button><Button size="sm" onClick={() => setEditor({ id: null, importing: false })}>New document</Button></div>}{["overview", "analytics", "health"].includes(page) && <Button variant="outline" size="sm" disabled={!docs.length} onClick={exportReport}><Download />Export report</Button>}</div>
    {docsQuery.error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive p-4 text-sm text-destructive"><span>Could not load the library: {docsQuery.error.message}</span><Button variant="outline" onClick={() => void docsQuery.refetch()}>Retry</Button></div>}
    {docsQuery.isPending ? <p role="status" className="p-8 text-sm text-muted-foreground">Loading company knowledge…</p> : <>
      {["documents", "overview", "health", "pipeline", "analytics"].includes(page) && <Summary docs={docs} />}
      {page === "documents" && <Library key={`${params.get("tag")}:${params.get("source")}`} docs={docs} open={open} create={importing => setEditor({ id: null, importing })} initialTag={params.get("tag") ?? ""} initialSource={params.get("source") ?? ""} />}
      {page === "spaces" && <GroupedLibrary docs={docs} by="tag" companyId={companyId} refresh={refresh} filter={tag => navigate("documents", tag === "Untagged" ? "__untagged__" : tag)} />}
      {page === "sources" && <GroupedLibrary docs={docs} by="source" filter={source => navigate("documents", undefined, source)} />}
      {(page === "explorer" || page === "playground") && <Retrieval key={page} companyId={companyId} playground={page === "playground"} open={open} />}
      {page === "overview" && <div className="space-y-4"><div className="grid gap-4 lg:grid-cols-2"><Panel title="Index coverage" description="Computed from current document states"><div className="space-y-3 p-4"><div className="flex items-center justify-between text-sm"><span>Current, indexed documents</span><strong className="font-mono">{summary.total ? Math.round(summary.indexed / summary.total * 100) : 0}%</strong></div><progress className="knowledge-progress w-full" max={Math.max(1, summary.total)} value={summary.indexed} aria-label="Index coverage" /><p className="text-xs text-muted-foreground">{formatNumber(summary.chunks)} indexed chunks across {formatNumber(summary.total)} documents.</p></div></Panel><Panel title="Quick actions" description="Build and explore your library"><div className="flex flex-wrap gap-2 p-4"><Button onClick={() => setEditor({ id: null, importing: true })}>Import knowledge</Button><Button variant="outline" onClick={() => navigate("explorer")}>Search knowledge</Button><Button variant="outline" onClick={() => navigate("pipeline")}>View pipeline</Button></div></Panel></div><Panel title="Recently updated" action={<Button variant="ghost" size="sm" onClick={() => navigate("documents")}>View library</Button>}><DocumentTable docs={docs.slice(0, 8)} open={open} /></Panel></div>}
      {page === "health" && <div className="space-y-4"><Notice>Attention includes failed indexing and documents whose indexed revision is out of date. Content accuracy and semantic duplication need a separate evaluation dataset.</Notice><Panel title="Documents requiring attention" description="Inspect failures and reindex stale content."><DocumentTable docs={attention} open={open} /></Panel></div>}
      {page === "pipeline" && <Pipeline companyId={companyId} docs={docs} open={open} refresh={refresh} />}
      {page === "audit" && <Audit companyId={companyId} />}
      {page === "analytics" && <div className="space-y-4"><Panel title="Library measurements" description="Calculated from the current library; no illustrative metrics."><dl className="grid gap-4 p-4 text-sm sm:grid-cols-2"><dt className="text-muted-foreground">Index coverage</dt><dd className="font-mono">{summary.total ? Math.round(summary.indexed / summary.total * 100) : 0}%</dd><dt className="text-muted-foreground">Indexed chunks</dt><dd className="font-mono">{formatNumber(summary.chunks)}</dd><dt className="text-muted-foreground">Tagged documents</dt><dd className="font-mono">{docs.filter(d => d.tags.length).length} / {summary.total}</dd></dl></Panel><Notice>Historical search volume, P95 latency, recall and golden-dataset evaluation are not collected by the current knowledge API. Use Retrieval Playground to inspect live results.</Notice><Button variant="outline" onClick={() => navigate("playground")}>Open retrieval playground</Button></div>}
      {["review", "access", "integrations", "settings"].includes(page) && <OperationalInfo page={page} companyId={companyId} />}
    </>}
    {editor && <DocumentDialog companyId={companyId} id={editor.id} importing={editor.importing} close={() => setEditor(null)} changed={refresh} />}
  </div>;
}


