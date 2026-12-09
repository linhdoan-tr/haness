import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Bot, CheckCircle2, ChevronLeft, ChevronRight, Circle, CircleAlert, CircleDot, Clock3, FileText, Folder, Loader2, PauseCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface TaskTableRow {
  key: string; kind: "agent" | "issue"; title: string; sub: string; projectId: string | null;
  status: string; statusLabel: string; updatedAt: string; lastRunStatus: string | null; lastRunAt: string | null; href: string;
}
type SortKey = "title" | "project" | "status" | "updatedAt";
function statusPresentation(status: string): { tone: string; icon: LucideIcon } {
  if (["completed", "done"].includes(status)) return { tone: "success", icon: CheckCircle2 };
  if (["failed", "blocked"].includes(status)) return { tone: "danger", icon: CircleAlert };
  if (["running", "in_progress"].includes(status)) return { tone: "info", icon: CircleDot };
  if (["needs_review", "needs_input", "waiting", "in_review"].includes(status)) return { tone: "warning", icon: PauseCircle };
  if (status === "queued") return { tone: "info", icon: Clock3 };
  return { tone: "neutral", icon: Circle };
}
export function TaskStatusPill({ status, label }: { status: string; label?: string }) {
  const { tone, icon: Icon } = statusPresentation(status);
  return <span className={cn("task-table-status", `task-table-status-${tone}`)}><Icon aria-hidden="true" className="size-3.5"/>{label || status.replace(/_/g, " ")}</span>;
}
function TimeCell({ value }: { value: string | null }) {
  if (!value || Number.isNaN(Date.parse(value))) return <span className="text-muted-foreground">—</span>;
  const date = new Date(value);
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  const relative = minutes < 1 ? "Just now" : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : minutes < 43200 ? `${Math.floor(minutes / 1440)}d ago` : date.toLocaleDateString();
  return <time dateTime={value} title={date.toLocaleString()} className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{relative}</time>;
}

export function TaskTable({ rows, projectNames, filterKey, loading = false, onClear, onCreate }: { rows: TaskTableRow[]; projectNames: Map<string, string>; filterKey: string; loading?: boolean; onClear: () => void; onCreate: () => void }) {
  const [sort, setSort] = useState<SortKey>("updatedAt");
  const [descending, setDescending] = useState(true);
  const [pageState, setPageState] = useState({ key: filterKey, index: 0 });
  const [pageSize, setPageSize] = useState(25);
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const left = sort === "project" ? projectNames.get(a.projectId ?? "") ?? "" : sort === "status" ? a.statusLabel : a[sort];
    const right = sort === "project" ? projectNames.get(b.projectId ?? "") ?? "" : sort === "status" ? b.statusLabel : b[sort];
    return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" }) * (descending ? -1 : 1);
  }), [rows, sort, descending, projectNames]);
  const page = Math.min(pageState.key === filterKey ? pageState.index : 0, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const setPage = (index: number) => setPageState({ key: filterKey, index });
  const from = page * pageSize;
  const columns: Array<{ key?: SortKey; label: string; className?: string }> = [{ key: "title", label: "Task", className: "w-[35%] min-w-72" }, { label: "Kind", className: "w-[10%]" }, { key: "project", label: "Project", className: "w-[17%]" }, { key: "status", label: "Status", className: "w-[14%]" }, { label: "Last run", className: "w-[14%]" }, { key: "updatedAt", label: "Updated", className: "w-[10%]" }];
  return <>
    <div className="max-h-[65vh] overflow-auto" tabIndex={0} role="region" aria-label="Tasks table" aria-busy={loading}>
      <table className="task-data-table w-full min-w-[1120px] table-fixed border-collapse text-sm">
        <caption className="sr-only">Tasks across projects. Sort using column headings and open a task by its title.</caption>
        <thead className="sticky top-0 z-10 bg-muted"><tr>{columns.map(column => <th key={column.label} scope="col" className={cn("border-b border-border px-4 py-3 text-left text-xs font-semibold text-muted-foreground", column.className)} aria-sort={column.key ? sort === column.key ? descending ? "descending" : "ascending" : "none" : undefined}>{column.key ? <button type="button" className="inline-flex items-center gap-2 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" onClick={() => { const key = column.key!; if (sort === key) setDescending(!descending); else { setSort(key); setDescending(key === "updatedAt"); } setPage(0); }}>{column.label}{sort === column.key ? descending ? <ArrowDown className="size-3.5 text-foreground"/> : <ArrowUp className="size-3.5 text-foreground"/> : <ArrowUpDown className="size-3 opacity-50"/>}</button> : column.label}</th>)}</tr></thead>
        <tbody className="divide-y divide-border">{sorted.slice(from, from + pageSize).map(row => {
          const KindIcon = row.kind === "agent" ? Bot : FileText;
          return <tr key={row.key} className="group transition-colors hover:bg-muted/60 focus-within:bg-muted/60">
            <td className="px-4 py-3"><div className="flex items-start gap-3"><span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground"><KindIcon className="size-4" aria-hidden="true"/></span><div className="min-w-0"><Link to={row.href} className="block break-words font-semibold leading-5 text-foreground decoration-foreground/40 underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring">{row.title}</Link><span className="mt-1 block font-mono text-[11px] text-muted-foreground">{row.sub}</span></div></div></td>
            <td className="px-4 py-3"><span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"><KindIcon className="size-3.5" aria-hidden="true"/>{row.kind === "agent" ? "Agent task" : "Issue"}</span></td>
            <td className="px-4 py-3"><span className="flex items-start gap-2 text-xs leading-5"><Folder aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"/><span className="break-words">{row.projectId ? projectNames.get(row.projectId) ?? "Unavailable project" : "No project"}</span></span></td>
            <td className="px-4 py-3"><TaskStatusPill status={row.status} label={row.statusLabel}/></td>
            <td className="px-4 py-3">{row.lastRunStatus ? <div className="space-y-1"><TaskStatusPill status={row.lastRunStatus}/><div className="pl-0.5"><TimeCell value={row.lastRunAt}/></div></div> : <span className="text-xs text-muted-foreground">{row.kind === "agent" ? "Not run yet" : "Not applicable"}</span>}</td>
            <td className="px-4 py-3"><TimeCell value={row.updatedAt}/></td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <div className="flex flex-col items-center gap-2 px-4 py-12 text-center"><SearchEmpty/><h2 className="text-sm font-semibold">No tasks to display</h2><p className="max-w-sm text-xs text-muted-foreground">Try clearing your filters, or create a task to start tracking work.</p><div className="mt-2 flex gap-2"><Button variant="outline" size="sm" onClick={onClear}>Clear filters</Button><Button size="sm" onClick={onCreate}>Create task</Button></div></div>}
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/30 px-4 py-3"><p className="text-xs tabular-nums text-muted-foreground" role="status">{rows.length ? `${from + 1}–${Math.min(from + pageSize, rows.length)} of ${rows.length} tasks` : "0 tasks"}{loading && <Loader2 className="ml-2 inline size-3 animate-spin"/>}</p><div className="flex items-center gap-3"><NativeSelect aria-label="Rows per page" className="h-8 w-auto text-xs" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(0); }}>{[25, 50, 100].map(size => <option key={size} value={size}>{size} / page</option>)}</NativeSelect><span className="text-xs tabular-nums text-muted-foreground">Page {page + 1} of {Math.max(1, Math.ceil(rows.length / pageSize))}</span><div className="flex gap-1"><Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft/></Button><Button variant="outline" size="icon-sm" aria-label="Next page" disabled={from + pageSize >= rows.length} onClick={() => setPage(page + 1)}><ChevronRight/></Button></div></div></footer>
  </>;
}
function SearchEmpty() { return <FileText className="mb-1 size-7 text-muted-foreground" aria-hidden="true"/>; }
