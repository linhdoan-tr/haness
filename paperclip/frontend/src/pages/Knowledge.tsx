import { useCallback, useEffect, useState } from "react";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import {
  knowledgeApi,
  type KnowledgeSummary,
  type KnowledgeSearchHit,
} from "@/api/knowledge";

/**
 * Knowledge "Second Brain": a company-scoped library of documents that get
 * embedded into the vector store (rag-service) and surfaced by semantic search
 * and to agents. Users add/edit/delete documents here and search them.
 */
export function KnowledgePage() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();

  const [docs, setDocs] = useState<KnowledgeSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Editor state (create or edit).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [saving, setSaving] = useState(false);

  // Search state.
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<KnowledgeSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    setBreadcrumbs([{ label: "Knowledge" }]);
  }, [setBreadcrumbs]);

  const reload = useCallback(async () => {
    if (!selectedCompanyId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await knowledgeApi.list(selectedCompanyId);
      setDocs(res.documents);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [selectedCompanyId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const resetEditor = () => {
    setEditingId(null);
    setTitle("");
    setBody("");
    setTags("");
  };

  const save = async () => {
    if (!selectedCompanyId || !body.trim()) return;
    setSaving(true);
    setError(null);
    const input = {
      title: title.trim() || null,
      body,
      tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
    };
    try {
      if (editingId) await knowledgeApi.update(selectedCompanyId, editingId, input);
      else await knowledgeApi.create(selectedCompanyId, input);
      resetEditor();
      await reload();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const startEdit = async (id: string) => {
    if (!selectedCompanyId) return;
    const res = await knowledgeApi.get(selectedCompanyId, id);
    setEditingId(id);
    setTitle(res.document.title ?? "");
    setBody(res.document.body);
    setTags((res.document.tags ?? []).join(", "));
  };

  const remove = async (id: string) => {
    if (!selectedCompanyId) return;
    await knowledgeApi.remove(selectedCompanyId, id);
    if (editingId === id) resetEditor();
    await reload();
  };

  const reindex = async (id: string) => {
    if (!selectedCompanyId) return;
    await knowledgeApi.reindex(selectedCompanyId, id);
    setTimeout(() => void reload(), 1500);
  };

  const runSearch = async () => {
    if (!selectedCompanyId || !query.trim()) return;
    setSearching(true);
    setError(null);
    try {
      const res = await knowledgeApi.search(selectedCompanyId, query.trim(), 8);
      setResults(res.results);
    } catch (err) {
      setError(String(err));
    } finally {
      setSearching(false);
    }
  };

  if (!selectedCompanyId) {
    return <div className="mx-auto max-w-4xl p-6 text-sm text-muted-foreground">Select an organization to manage knowledge.</div>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-6">
      <div>
        <h1 className="text-xl font-semibold">Knowledge</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          A central library of documents, embedded for semantic search and made available to agents.
        </p>
      </div>

      {error && <div className="rounded border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}

      {/* Semantic search */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-muted-foreground">Search</h2>
        <div className="flex gap-2">
          <input
            className="flex-1 rounded border bg-background px-3 py-2 text-sm"
            placeholder="Ask a question or search your knowledge…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void runSearch()}
          />
          <button
            className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            onClick={() => void runSearch()}
            disabled={searching || !query.trim()}
          >
            {searching ? "Searching…" : "Search"}
          </button>
        </div>
        {results && (
          <div className="space-y-2">
            {results.length === 0 && <p className="text-sm text-muted-foreground">No results.</p>}
            {results.map((r, i) => (
              <div key={`${r.documentId}-${r.chunkIndex}-${i}`} className="rounded border p-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{r.title ?? "Untitled"}</span>
                  <span className="text-xs text-muted-foreground">score {r.score.toFixed(3)}</span>
                </div>
                {r.heading && <div className="text-xs text-muted-foreground">{r.heading}</div>}
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{r.snippet}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Editor */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-muted-foreground">{editingId ? "Edit document" : "Add document"}</h2>
        <input
          className="w-full rounded border bg-background px-3 py-2 text-sm"
          placeholder="Title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          className="h-40 w-full rounded border bg-background px-3 py-2 font-mono text-sm"
          placeholder="Markdown content…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <input
          className="w-full rounded border bg-background px-3 py-2 text-sm"
          placeholder="Tags (comma-separated)"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
        <div className="flex gap-2">
          <button
            className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            onClick={() => void save()}
            disabled={saving || !body.trim()}
          >
            {saving ? "Saving…" : editingId ? "Update" : "Add"}
          </button>
          {editingId && (
            <button className="rounded border px-4 py-2 text-sm" onClick={resetEditor}>
              Cancel
            </button>
          )}
        </div>
      </section>

      {/* Document list */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-muted-foreground">Documents {loading && "…"}</h2>
        {docs.length === 0 && !loading && <p className="text-sm text-muted-foreground">No documents yet.</p>}
        <div className="space-y-2">
          {docs.map((d) => (
            <div key={d.id} className="flex items-center justify-between rounded border p-3 text-sm">
              <div className="min-w-0">
                <div className="truncate font-medium">{d.title ?? "Untitled"}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <IngestBadge status={d.ingest.status} stale={d.ingest.stale} />
                  <span>{d.ingest.chunkCount} chunks</span>
                  {d.tags.map((t) => (
                    <span key={t} className="rounded bg-muted px-1.5 py-0.5">{t}</span>
                  ))}
                  {d.ingest.error && <span className="text-destructive">{d.ingest.error}</span>}
                </div>
              </div>
              <div className="ml-3 flex shrink-0 gap-2">
                <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => void reindex(d.id)}>Reindex</button>
                <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => void startEdit(d.id)}>Edit</button>
                <button className="text-xs text-destructive hover:underline" onClick={() => void remove(d.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function IngestBadge({ status, stale }: { status: string; stale: boolean }) {
  const label = stale ? "stale" : status;
  const tone =
    status === "indexed" && !stale
      ? "bg-primary/15 text-primary"
      : status === "failed"
        ? "bg-destructive/15 text-destructive"
        : "bg-muted text-muted-foreground";
  return <span className={`rounded px-1.5 py-0.5 ${tone}`}>{label}</span>;
}
