import type { ReactNode } from "react";
import { FileText, Info, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { KnowledgeSummary } from "@/api/knowledge";
import { formatDateTime, formatNumber } from "@/lib/utils";
import { indexStatus } from "./model";

export function Notice({ children }: { children: ReactNode }) {
  return <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground"><Info className="size-4 shrink-0" /><div>{children}</div></div>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-center gap-3 p-8 text-center text-sm text-muted-foreground"><FileText className="size-8" /><div>{children}</div></div>;
}
export function Panel({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="min-w-0 overflow-hidden rounded-xl border bg-card"><div className="flex flex-wrap items-center justify-between gap-3 border-b p-4"><div className="space-y-1"><h3 className="text-sm font-semibold">{title}</h3>{description && <p className="text-xs text-muted-foreground">{description}</p>}</div>{action}</div>{children}</section>;
}
export function IndexBadge({ doc }: { doc: KnowledgeSummary }) {
  const status = indexStatus(doc);
  const inProgress = status === "pending" || status === "indexing";
  const label = status === "stale" ? "Needs reindex" : status === "indexing" ? "Indexing…" : status === "pending" ? "Queued…" : status.charAt(0).toUpperCase() + status.slice(1);
  return <Badge variant={status === "failed" ? "destructive" : status === "indexed" ? "default" : "secondary"}>{inProgress && <Loader2 className="size-3 animate-spin" />}{label}</Badge>;
}
export function DocumentTable({ docs, open, action }: { docs: KnowledgeSummary[]; open: (id: string) => void; action?: (doc: KnowledgeSummary) => ReactNode }) {
  if (!docs.length) return <Empty>No documents match this view.</Empty>;
  return <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-muted/40 text-xs text-muted-foreground"><tr>{["Document", "Index status", "Chunks", "Source", "Updated", "Actions"].map(h => <th key={h} scope="col" className="whitespace-nowrap p-3 font-medium">{h}</th>)}</tr></thead><tbody>{docs.map(doc => <tr key={doc.id} className="border-t hover:bg-muted/30"><td className="p-3"><Button variant="link" className="h-auto max-w-xs justify-start whitespace-normal p-0 text-left" onClick={() => open(doc.id)}><FileText className="size-4" />{doc.title || "Untitled document"}</Button><div className="flex flex-wrap gap-1 pt-1">{doc.tags.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}</div></td><td className="p-3"><IndexBadge doc={doc} /></td><td className="p-3 font-mono tabular-nums">{formatNumber(doc.ingest.chunkCount)}</td><td className="max-w-xs break-words p-3 text-xs text-muted-foreground">{doc.source}</td><td className="whitespace-nowrap p-3 font-mono text-xs">{formatDateTime(doc.updatedAt)}</td><td className="p-3">{action?.(doc) ?? <Button size="sm" variant="ghost" onClick={() => open(doc.id)}>View</Button>}</td></tr>)}</tbody></table></div>;
}
