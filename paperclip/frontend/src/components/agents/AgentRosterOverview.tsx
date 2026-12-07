import type { Agent } from "@paperclipai/shared";
import { Activity, AlertTriangle, Bot, Pause, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatNumber } from "@/lib/utils";

export function AgentRosterOverview({ agents, onNewAgent }: { agents: Agent[]; onNewAgent: () => void }) {
  let active = 0;
  let paused = 0;
  let errors = 0;
  for (const agent of agents) {
    if (["active", "running", "idle"].includes(agent.status)) active += 1;
    if (agent.status === "paused") paused += 1;
    if (agent.status === "error") errors += 1;
  }
  const metrics = [
    { label: "Total agents", count: agents.length, Icon: Bot },
    { label: "Active", count: active, Icon: Activity },
    { label: "Paused", count: paused, Icon: Pause },
    { label: "Errors", count: errors, Icon: AlertTriangle },
  ];
  return <>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Agents</h1>
        <p className="text-xs text-muted-foreground">Manage your company’s agents, harnesses and model connections.</p>
      </div>
      <Button size="sm" onClick={onNewAgent}><Plus aria-hidden />New Agent</Button>
    </header>
    <div aria-label="Agent summary" className="grid grid-cols-2 divide-x divide-border rounded-xl border bg-card xl:grid-cols-4">
      {metrics.map(({ label, count, Icon }) => <div key={label} className="flex items-center gap-3 p-4">
        <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0"><p className="text-xs text-muted-foreground">{label}</p><p className="font-mono text-2xl font-semibold tabular-nums">{formatNumber(count)}</p></div>
      </div>)}
    </div>
  </>;
}
