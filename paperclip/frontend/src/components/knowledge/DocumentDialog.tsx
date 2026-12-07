import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Pencil, RefreshCw, Trash2, Upload } from "lucide-react";
import { knowledgeApi, type KnowledgeDocument, type KnowledgeInput } from "@/api/knowledge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/utils";
import { downloadFile } from "./model";
import { IndexBadge, Notice } from "./shared";

export function DocumentDialog({ companyId, id, importing, close, changed }: {
  companyId: string; id: string | null; importing: boolean; close: () => void; changed: () => Promise<unknown>;
}) {
  const detail = useQuery({ queryKey: ["knowledge", companyId, "document", id], queryFn: () => knowledgeApi.get(companyId, id!), enabled: !!id });
  return <Dialog open onOpenChange={open => { if (!open) close(); }}><DialogContent className="knowledge-dialog overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>{id ? "Document details" : importing ? "Import knowledge" : "New document"}</DialogTitle><DialogDescription>{id ? "Inspect content, metadata and the latest indexing state." : "Add text to your company library. Saving starts indexing automatically."}</DialogDescription></DialogHeader>
    {id && detail.isPending ? <p role="status">Loading document…</p> : detail.error ? <div role="alert" className="space-y-3 text-sm text-destructive"><p>{detail.error.message}</p><Button variant="outline" onClick={() => void detail.refetch()}>Retry</Button></div> : <DocumentForm key={detail.data ? `${detail.data.document.id}:${detail.data.document.updatedAt}` : "new"} companyId={companyId} doc={detail.data?.document} importing={importing} close={close} changed={changed} />}
  </DialogContent></Dialog>;
}
function DocumentForm({ companyId, doc, importing, close, changed }: {
  companyId: string; doc?: KnowledgeDocument; importing: boolean; close: () => void; changed: () => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(!doc);
  const [title, setTitle] = useState(doc?.title ?? "");
  const [body, setBody] = useState(doc?.body ?? "");
  const [tags, setTags] = useState(doc?.tags.join(", ") ?? "");
  const [source, setSource] = useState(doc?.source ?? "manual");
  const [step, setStep] = useState(importing ? 0 : 1);
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mutation = useMutation({ mutationFn: async (action: "save" | "delete" | "reindex") => {
    if (action === "delete" && doc) await knowledgeApi.remove(companyId, doc.id);
    else if (action === "reindex" && doc) await knowledgeApi.reindex(companyId, doc.id);
    else {
      const input: KnowledgeInput = { title: title.trim() || null, body, source: source.trim() || "manual", folderId: doc?.folderId ?? null, tags: [...new Set(tags.split(",").map(t => t.trim()).filter(Boolean))] };
      if (doc) await knowledgeApi.update(companyId, doc.id, input);
      else await knowledgeApi.create(companyId, input);
    }
  }, onSuccess: async () => { await changed(); close(); } });
  const submit = (e: FormEvent) => { e.preventDefault(); mutation.mutate("save"); };
  return <div className="space-y-4">
    {mutation.error && <p role="alert" className="text-sm text-destructive">{mutation.error.message}</p>}
    {!editing && doc ? <>
      <div className="flex flex-wrap items-center gap-3"><h2 className="text-xl font-semibold break-words">{doc.title || "Untitled document"}</h2><IndexBadge doc={doc} /></div>
      <dl className="grid grid-cols-2 gap-3 text-xs"><dt className="text-muted-foreground">Source</dt><dd className="break-all">{doc.source}</dd><dt className="text-muted-foreground">Tags / spaces</dt><dd>{doc.tags.join(", ") || "Untagged"}</dd><dt className="text-muted-foreground">Chunks</dt><dd className="font-mono">{doc.ingest.chunkCount}</dd><dt className="text-muted-foreground">Last indexed</dt><dd className="font-mono">{doc.ingest.lastIndexedAt ? formatDateTime(doc.ingest.lastIndexedAt) : "Not indexed"}</dd></dl>
      {doc.ingest.error && <p role="alert" className="rounded-lg border border-destructive p-3 text-sm text-destructive break-words">{doc.ingest.error}</p>}
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-4 font-sans text-sm leading-relaxed">{doc.body}</pre>
      {confirmDelete ? <Notice><p>Delete “{doc.title || "Untitled document"}” and its search index? This cannot be undone.</p><div className="flex gap-2 pt-3"><Button variant="outline" disabled={mutation.isPending} onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="destructive" disabled={mutation.isPending} onClick={() => mutation.mutate("delete")}>Delete document</Button></div></Notice> : null}
      <DialogFooter className="flex-wrap gap-2"><Button variant="ghost" className="mr-auto text-destructive" disabled={mutation.isPending} onClick={() => setConfirmDelete(true)}><Trash2 />Delete</Button><Button variant="outline" onClick={() => downloadFile(`${doc.title || "document"}.md`, doc.body, "text/markdown")}><Download />Download</Button><Button variant="outline" disabled={mutation.isPending || doc.ingest.status === "indexing"} onClick={() => mutation.mutate("reindex")}><RefreshCw />Reindex</Button><Button onClick={() => setEditing(true)} disabled={mutation.isPending}><Pencil />Edit</Button></DialogFooter>
    </> : step === 0 ? <>
      <label className="flex cursor-pointer flex-col items-center gap-3 rounded-xl border border-dashed bg-muted/30 p-8 text-center"><Upload className="size-8 text-muted-foreground" /><span className="font-medium">Choose a text document</span><span className="text-xs text-muted-foreground">Markdown, TXT, CSV, JSON, HTML or XML · up to 2 MB</span><Input aria-label="Choose document file" type="file" accept=".md,.txt,.csv,.json,.html,.xml" disabled={reading} onChange={async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        setFileError("");
        if (file.size > 2_000_000 || !/\.(md|txt|csv|json|html|xml)$/i.test(file.name)) { setFileError("Choose a supported text file smaller than 2 MB. PDF and Office extraction are not available."); return; }
        setReading(true);
        try { const text = await file.text(); if (!text.trim()) throw new Error("The selected file is empty."); setTitle(file.name); setSource("upload"); setBody(text); setStep(1); } catch (err) { setFileError(err instanceof Error ? err.message : "Cannot read this file. Try again."); } finally { setReading(false); }
      }} /></label>{fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}<DialogFooter><Button variant="outline" disabled={reading} onClick={close}>Cancel</Button></DialogFooter>
    </> : <form onSubmit={submit} className="space-y-4">
      {importing && <Notice>Review the imported content and metadata before adding it to the library.</Notice>}
      <div className="grid gap-4 sm:grid-cols-2"><label className="space-y-2 text-sm font-medium">Title<Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Document title" disabled={mutation.isPending} /></label><label className="space-y-2 text-sm font-medium">Source<Input value={source} onChange={e => setSource(e.target.value)} placeholder="manual, upload or source name" disabled={mutation.isPending} /></label></div>
      <label className="block space-y-2 text-sm font-medium">Tags / knowledge spaces<Input value={tags} onChange={e => setTags(e.target.value)} placeholder="Engineering, Security, Policies" disabled={mutation.isPending} /></label>
      <label className="block space-y-2 text-sm font-medium">Content<Textarea value={body} onChange={e => setBody(e.target.value)} rows={12} required placeholder="Write or paste document content…" disabled={mutation.isPending} /></label>
      <DialogFooter className="items-center justify-between sm:justify-between"><Button type="button" variant="ghost" disabled={mutation.isPending} onClick={close}>Cancel</Button><div className="flex gap-2">{importing && <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setStep(0)}>Choose another file</Button>}<Button type="submit" disabled={mutation.isPending || !body.trim()}>{mutation.isPending ? "Saving…" : doc ? "Save changes" : "Add to library"}</Button></div></DialogFooter>
    </form>}
  </div>;
}


