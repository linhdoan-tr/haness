import { type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { FlaskConical, Search } from "lucide-react";
import { knowledgeApi } from "@/api/knowledge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Notice, Panel } from "./shared";
import { usePersistedState } from "./usePersistedState";

export function Retrieval({ companyId, playground, open }: { companyId: string; playground: boolean; open: (id: string) => void }) {
  // Persist the typed query/params so switching tabs doesn't clear them.
  const [query, setQuery] = usePersistedState(playground ? "retrieval.pg.query" : "retrieval.query", "");
  const [topK, setTopK] = usePersistedState("retrieval.topK", 8);
  const [minScore, setMinScore] = usePersistedState("retrieval.minScore", 0);
  const search = useMutation({ mutationFn: async (input: { query: string; topK: number; minScore: number }) => {
    const start = performance.now();
    const response = await knowledgeApi.search(companyId, input.query, input.topK);
    return { ...response, elapsed: Math.round(performance.now() - start), minScore: input.minScore };
  } });
  const run = (e: FormEvent) => { e.preventDefault(); if (query.trim()) search.mutate({ query: query.trim(), topK, minScore: playground ? minScore : 0 }); };
  const results = search.data?.results.filter(r => r.score >= search.data!.minScore);
  return <div className="space-y-4"><div className={playground ? "grid gap-4 lg:grid-cols-2" : ""}>
    <Panel title={playground ? "Test a retrieval query" : "Search company knowledge"} description="Search the live knowledge index and inspect the original sources.">
      <form onSubmit={run} className="space-y-4 p-4"><label className="block space-y-2 text-sm font-medium">{playground ? "Test query" : "Search query"}{playground ? <Textarea placeholder="Which policies apply to this decision?" value={query} onChange={e => setQuery(e.target.value)} required /> : <Input placeholder="Search policies, architecture, business rules…" value={query} onChange={e => setQuery(e.target.value)} required />}</label>
        {playground && <div className="grid grid-cols-2 gap-4"><label className="space-y-2 text-sm">Top K<Input type="number" min={1} max={20} step={1} value={topK} onChange={e => setTopK(Number(e.target.value))} required /></label><label className="space-y-2 text-sm">Minimum score<Input type="number" min={0} max={1} step={0.05} value={minScore} onChange={e => setMinScore(Number(e.target.value))} required /></label></div>}
        <Button type="submit" disabled={search.isPending || !query.trim()}>{playground ? <FlaskConical /> : <Search />}{search.isPending ? "Searching…" : playground ? "Run retrieval" : "Search"}</Button>
      </form>
    </Panel>
    {playground && <Panel title="Request preview" description="The server applies company isolation and calls the configured RAG service."><pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">{`POST /api/companies/${companyId}/knowledge/search\n\n${JSON.stringify({ query: query.trim(), topK }, null, 2)}`}</pre><div className="p-4 pt-0"><Notice>Retrieval uses the server’s configured strategy. Minimum score filters the returned candidates in this view. Scores are similarity values, not confidence estimates.</Notice></div></Panel>}
  </div>
    {search.error && <div role="alert" className="rounded-lg border border-destructive p-4 text-sm text-destructive">Search failed: {search.error.message}. Check the RAG service and retry.</div>}
    <Panel title="Search results" description={search.isPending ? "Searching the live index…" : search.data ? `${results?.length ?? 0} results for “${search.data.query}” · ${search.data.elapsed} ms` : "Results will appear after your first search."}>
      {search.isPending ? <p role="status" className="p-8 text-sm text-muted-foreground">Retrieving knowledge…</p> : results?.length ? <div className="divide-y">{results.map((hit, i) => <article key={`${hit.documentId}-${hit.chunkIndex}-${i}`} className="space-y-3 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><Button variant="link" className="h-auto whitespace-normal p-0 text-left" onClick={() => open(hit.documentId)}>{hit.title || "Untitled document"}</Button>{playground && <span className="font-mono text-xs">#{i + 1} · {hit.score.toFixed(3)}</span>}</div>{hit.heading && <h3 className="text-sm font-medium">{hit.heading}</h3>}<p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{hit.snippet || hit.text}</p><div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span className="font-mono">Chunk {hit.chunkIndex + 1} · {hit.source || "Knowledge library"}</span><Button size="sm" variant="ghost" onClick={() => open(hit.documentId)}>View source</Button></div></article>)}</div> : <Empty>{search.data ? "No results above the selected threshold. Try another query or check document indexing." : "Enter a query to find knowledge and trace each answer to its source."}</Empty>}
    </Panel>
  </div>;
}
