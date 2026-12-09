import { useMemo, useState } from "react";
import { Activity, ArrowDownUp, ArrowRight, Bot, ChevronRight, Search, Terminal, Workflow } from "lucide-react";
import type { AgentTaskRunWithSteps } from "@paperclipai/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { cn } from "@/lib/utils";

type TraceKind = "tool" | "runtime" | "workflow" | "handoff";
type TraceEntry = { id: string; kind: TraceKind; at: string; title: string; detail?: string; input?: string; output?: string; stepId?: string; actor: string; error?: boolean };
const labels: Record<TraceKind, string> = { tool: "Tool call", runtime: "Runtime", workflow: "Activity", handoff: "Workflow handoff" };
const icons = { tool: Terminal, runtime: Bot, workflow: Activity, handoff: Workflow };
const formatTime = (at: string) => new Date(at).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function buildExecutionTrace(run: AgentTaskRunWithSteps): TraceEntry[] {
  const entries: TraceEntry[] = (run.execution?.events ?? []).map((event, index) => {
    const step = run.steps.find(item => item.id === event.stepId);
    return { id: `activity-${index}`, kind: "workflow", at: event.at, title: event.message, detail: event.kind, stepId: event.stepId, actor: step?.agentName || step?.nodeName || "Orchestrator", error: /failed|error/.test(event.kind) };
  });
  for (const step of run.steps) {
    const actor = step.agentName || step.role || step.nodeName;
    for (const [index, tool] of (step.evidence?.toolCalls ?? []).entries()) entries.push({ id: `${step.id}-tool-${index}`, kind: "tool", at: tool.at, title: tool.name, input: tool.input, output: tool.output, actor, stepId: step.id });
    for (const [index, event] of (step.evidence?.runtimeEvents ?? []).entries()) entries.push({ id: `${step.id}-runtime-${index}`, kind: "runtime", at: event.at, title: event.type, detail: event.message, actor, stepId: step.id, error: /failed|error/.test(event.type) });
    const command = step.evidence?.command;
    if (command) {
      const recorded = entries.find(entry => entry.kind === "tool" && entry.stepId === step.id && entry.input === command.value);
      if (recorded) { recorded.output = [command.stdout, command.stderr, `Exit code: ${command.exitCode ?? "unknown"}`].filter(Boolean).join("\n"); recorded.error = command.exitCode !== null && command.exitCode !== 0; }
      else entries.push({ id: `${step.id}-command`, kind: "tool", at: command.finishedAt, title: step.nodeType === "integration" ? "HTTP integration" : "Shell command", input: command.value, output: [command.stdout, command.stderr, `Exit code: ${command.exitCode ?? "unknown"}`].filter(Boolean).join("\n"), actor, stepId: step.id, error: command.exitCode !== null && command.exitCode !== 0 });
    }
  }
  for (const edge of run.execution?.graph.edges ?? []) {
    const from = run.steps.find(step => step.nodeId === edge.from);
    const to = run.steps.find(step => step.nodeId === edge.to);
    if (!from || !to?.startedAt || from.status !== "completed") continue;
    entries.push({ id: `handoff-${edge.id}`, kind: "handoff", at: to.startedAt, title: `${from.agentName || from.nodeName} → ${to.agentName || to.nodeName}`, detail: `Workflow dependency: ${from.nodeName} → ${to.nodeName}. This records workflow sequencing, not a direct agent message.`, input: from.output ?? undefined, actor: to.agentName || to.nodeName, stepId: to.id });
  }
  return entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function ExecutionTrace({ run, onInspect }: { run: AgentTaskRunWithSteps; onInspect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [stepId, setStepId] = useState("all");
  const [newest, setNewest] = useState(false);
  const [limit, setLimit] = useState(100);
  const entries = useMemo(() => buildExecutionTrace(run), [run]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const result = entries.filter(entry => (kind === "all" || entry.kind === kind) && (stepId === "all" || entry.stepId === stepId) && (!needle || [entry.title, entry.actor, entry.detail, entry.input, entry.output].some(value => value?.toLowerCase().includes(needle))));
    return newest ? result.reverse() : result;
  }, [entries, query, kind, stepId, newest]);
  const active = run.status === "running" || run.status === "queued";
  return <section className="overflow-hidden rounded-xl border border-border bg-background">
    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border bg-muted/30 px-5 py-4">
      <div><h3 className="flex items-center gap-2 font-semibold"><Activity className="h-4 w-4"/>Execution trace <Badge variant="secondary">{entries.length}</Badge></h3><p className="mt-1 text-xs text-muted-foreground">Every recorded call and event across this run. Expand an event to inspect its evidence.</p></div>
      <Badge variant="outline" className="gap-2"><span className={cn("h-1.5 w-1.5 rounded-full", active ? "bg-emerald-500 motion-safe:animate-pulse" : "bg-muted-foreground")}/>{active ? "Following execution" : "Recorded execution"}</Badge>
    </div>
    <div className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-4">{(["tool", "handoff", "runtime", "workflow"] as const).map(value => { const Icon = icons[value]; return <button key={value} type="button" aria-pressed={kind === value} onClick={() => { setKind(kind === value ? "all" : value); setLimit(100); }} className={cn("flex items-center gap-3 bg-background px-5 py-4 text-left hover:bg-muted focus-visible:outline-ring", kind === value && "bg-muted")}><Icon className="h-4 w-4 text-muted-foreground"/><span><span className="block font-mono text-xl font-semibold tabular-nums">{entries.filter(entry => entry.kind === value).length}</span><span className="text-xs text-muted-foreground">{labels[value]}</span></span></button>; })}</div>
    <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
      <div className="relative min-w-48 flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"/><Input aria-label="Search execution trace" placeholder="Search calls, agents, inputs, outputs…" className="pl-9" value={query} onChange={event => { setQuery(event.target.value); setLimit(100); }}/></div>
      <NativeSelect aria-label="Filter event type" className="w-auto" value={kind} onChange={event => { setKind(event.target.value); setLimit(100); }}><option value="all">All events</option>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</NativeSelect>
      <NativeSelect aria-label="Filter agent or step" className="w-auto max-w-60" value={stepId} onChange={event => { setStepId(event.target.value); setLimit(100); }}><option value="all">All agents & steps</option>{run.steps.map(step => <option key={step.id} value={step.id}>{step.agentName ? `${step.agentName} · ` : ""}{step.nodeName}</option>)}</NativeSelect>
      <Button variant="outline" size="sm" onClick={() => setNewest(!newest)}><ArrowDownUp className="mr-2 h-3.5 w-3.5"/>{newest ? "Newest first" : "Oldest first"}</Button>
    </div>
    <div className="max-h-[680px] overflow-y-auto p-3 sm:p-5">
      {!filtered.length ? <div className="py-14 text-center"><Search className="mx-auto mb-3 h-6 w-6 text-muted-foreground"/><p className="text-sm font-medium">{entries.length ? "No matching events" : "No events recorded yet"}</p><p className="mt-1 text-xs text-muted-foreground">{entries.length ? "Try another search or clear your filters." : "Tool calls and runtime activity appear when reported by the execution provider."}</p></div> : <div className="space-y-2">{filtered.slice(0, limit).map(entry => { const Icon = icons[entry.kind]; return <details key={entry.id} className={cn("group rounded-lg border border-border bg-background open:shadow-sm", entry.error && "border-destructive/40")}>
        <summary className="flex cursor-pointer list-none items-start gap-3 rounded-lg p-3 hover:bg-muted/40 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className={cn("mt-0.5 rounded-md border border-border bg-muted/50 p-2", entry.error && "text-destructive")}><Icon className="h-4 w-4"/></span>
          <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2"><span className="break-all text-sm font-medium">{entry.title}</span><Badge variant="outline" className="text-[10px]">{labels[entry.kind]}</Badge>{entry.error && <Badge variant="destructive">Error</Badge>}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{entry.actor}{entry.detail ? ` · ${entry.detail}` : ""}</span></span>
          <time dateTime={entry.at} title={new Date(entry.at).toLocaleString()} className="pt-1 font-mono text-[11px] tabular-nums text-muted-foreground">{formatTime(entry.at)}</time><ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"/>
        </summary>
        <div className="space-y-3 border-t border-border bg-muted/20 p-4 sm:pl-16">
          <p className="text-xs text-muted-foreground">{new Date(entry.at).toLocaleString()} · {entry.actor}</p>
          {entry.detail && <p className="whitespace-pre-wrap break-words text-sm">{entry.detail}</p>}
          {([["Input", entry.input], ["Output", entry.output]] as const).map(([label, value]) => value != null ? <div key={label}><h4 className="mb-2 text-xs font-semibold text-muted-foreground">{label}</h4><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 font-mono text-xs leading-relaxed">{value || "Empty response"}</pre></div> : null)}
          {!entry.detail && entry.input == null && entry.output == null && <p className="text-xs text-muted-foreground">The provider recorded this call without an input or output payload.</p>}
          {entry.stepId && <Button variant="outline" size="sm" onClick={() => onInspect(entry.stepId!)}>Inspect step<ArrowRight className="ml-2 h-3 w-3"/></Button>}
        </div>
      </details>; })}</div>}
      {filtered.length > limit && <Button className="mt-4 w-full" variant="outline" onClick={() => setLimit(limit + 100)}>Show next {Math.min(100, filtered.length - limit)} events</Button>}
    </div>
    <div className="flex flex-wrap justify-between gap-2 border-t border-border bg-muted/20 px-5 py-3 text-xs text-muted-foreground"><span>{Math.min(limit, filtered.length)} of {filtered.length} matching events</span><span>Only recorded evidence · Workflow handoffs are dependency transitions</span></div>
  </section>;
}
