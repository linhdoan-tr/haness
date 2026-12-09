import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { AGENT_TASK_PRIORITIES, AGENT_TASK_STATUSES } from "@paperclipai/shared";
import type { AgentTask } from "@/api/agent-tasks";
import { Link } from "@/lib/router";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AGENT_TASK_STATUS_LABEL, agentTaskStatusVariant } from "@/lib/agent-task-meta";

export function ProjectTaskCollection({ tasks, onOpenTask, onCreateTask }: { tasks: AgentTask[]; onOpenTask?: (id: string) => void; onCreateTask?: () => void }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [priority, setPriority] = useState("all");
  const [grouped, setGrouped] = useState(true);
  const [sort, setSort] = useState("updated");
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const task of tasks) result.set(task.status, (result.get(task.status) ?? 0) + 1);
    return result;
  }, [tasks]);
  const filtered = useMemo(() => tasks.filter(task =>
    (status === "all" || task.status === status) && (priority === "all" || task.priority === priority) &&
    `${task.title} ${task.jiraKey ?? ""} ${task.type}`.toLowerCase().includes(search.trim().toLowerCase())
  ).sort((a, b) => sort === "title" ? a.title.localeCompare(b.title) : sort === "priority"
    ? AGENT_TASK_PRIORITIES.indexOf(b.priority) - AGENT_TASK_PRIORITIES.indexOf(a.priority)
    : b.updatedAt.localeCompare(a.updatedAt)), [tasks, status, priority, search, sort]);
  const completed = counts.get("completed") ?? 0;
  const groups = grouped ? AGENT_TASK_STATUSES.map(value => ({ label: AGENT_TASK_STATUS_LABEL[value], tasks: filtered.filter(task => task.status === value) })).filter(group => group.tasks.length)
    : [{ label: "All tasks", tasks: filtered }];
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">Project completion</span>
        <progress className="h-1.5 w-28 accent-primary sm:w-40" aria-label="Project task completion" value={completed} max={Math.max(1, tasks.length)} />
        <span className="text-xs tabular-nums text-muted-foreground">{completed}/{tasks.length} completed · {tasks.length ? Math.round(completed / tasks.length * 100) : 0}%</span>
      </div>
      {onCreateTask && <Button size="sm" onClick={onCreateTask}><Plus className="mr-1 h-4 w-4"/>New Task</Button>}
    </div>
    <div className="flex flex-wrap gap-2" aria-label="Task status filters">
      <Button size="sm" variant={status === "all" ? "secondary" : "outline"} aria-pressed={status === "all"} onClick={() => setStatus("all")}>All tasks <span className="font-mono">{tasks.length}</span></Button>
      {AGENT_TASK_STATUSES.map(value => <Button key={value} size="sm" variant={status === value ? "secondary" : "outline"} aria-pressed={status === value} onClick={() => setStatus(value)}>
        {AGENT_TASK_STATUS_LABEL[value]} <span className="font-mono text-muted-foreground">{counts.get(value) ?? 0}</span>
      </Button>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Input className="w-full sm:max-w-xs" aria-label="Search project tasks" placeholder="Search title, Jira key or task type…" value={search} onChange={event => setSearch(event.target.value)} />
      <NativeSelect className="w-auto" aria-label="Filter by priority" value={priority} onChange={event => setPriority(event.target.value)}>
        <option value="all">All priorities</option>{AGENT_TASK_PRIORITIES.map(value => <option key={value} value={value}>{value}</option>)}
      </NativeSelect>
      <NativeSelect className="w-auto" aria-label="Sort tasks" value={sort} onChange={event => setSort(event.target.value)}>
        <option value="updated">Recently updated</option><option value="priority">Highest priority</option><option value="title">Title A–Z</option>
      </NativeSelect>
      <Button size="sm" variant="outline" aria-pressed={grouped} onClick={() => setGrouped(!grouped)}>{grouped ? "Grouped by status" : "Group by status"}</Button>
      {search || status !== "all" || priority !== "all" ? <Button size="sm" variant="ghost" onClick={() => { setSearch(""); setStatus("all"); setPriority("all"); }}>Clear filters</Button> : null}
    </div>
    <p className="text-xs text-muted-foreground" role="status">Showing {filtered.length} of {tasks.length} tasks</p>
    {!filtered.length ? <div className="rounded-lg border border-border p-6 text-sm text-muted-foreground">No tasks match these filters. Try another search or clear the filters.</div> : null}
    {groups.map(group => <section key={group.label} className="space-y-2">
      {grouped ? <h3 className="text-sm font-semibold">{group.label} <span className="ml-1 font-mono text-muted-foreground">{group.tasks.length}</span></h3> : null}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-border text-left text-xs text-muted-foreground">
            {["Task", "Status", "Priority", "Execution progress", "Updated"].map(label => <th key={label} scope="col" className="px-4 py-3 font-medium">{label}</th>)}
          </tr></thead>
          <tbody>{group.tasks.map(task => <tr key={task.id} className="border-b border-border last:border-0 hover:bg-accent/40">
            <td className="min-w-48 px-4 py-3"><Link className="font-medium hover:underline focus-visible:underline" to={`/agent-tasks/${task.id}`} onClick={event => { if (onOpenTask && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); onOpenTask(task.id); } }}>
              {task.title}</Link><div className="mt-1 text-xs text-muted-foreground">{task.jiraKey || `Spec v${task.version}`} · {task.type}</div></td>
            <td className="px-4 py-3"><Badge variant={agentTaskStatusVariant(task.status)}>{AGENT_TASK_STATUS_LABEL[task.status]}</Badge></td>
            <td className="px-4 py-3 capitalize">{task.priority}</td>
            <td className="min-w-48 px-4 py-3"><TaskExecutionProgress task={task} /></td>
            <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground"><time dateTime={task.updatedAt}>{new Date(task.updatedAt).toLocaleString()}</time></td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>)}
  </div>;
}

function TaskExecutionProgress({ task }: { task: AgentTask }) {
  const progress = task.lastRunProgress;
  return <div className="space-y-1.5">
    <span className={task.lastRunStatus === "failed" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
      {task.lastRunStatus ? task.lastRunStatus.replace(/_/g, " ") : "Not run"}
      {progress && progress.total > 0 ? ` · ${progress.completed}/${progress.total} steps` : ""}
    </span>
    {progress && progress.total > 0 ? <progress className="block h-1.5 w-full accent-primary" aria-label={`${task.title}: completed workflow steps`} value={progress.completed} max={progress.total} /> : null}
  </div>;
}
