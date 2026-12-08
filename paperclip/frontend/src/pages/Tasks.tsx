import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, Plus } from "lucide-react";
import { useNavigate } from "@/lib/router";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useToastActions } from "@/context/ToastContext";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { CreateAgentTaskDialog } from "@/components/CreateAgentTaskDialog";
import { EmptyState } from "@/components/EmptyState";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { describeError } from "@/api/errors";
import { agentTasksApi } from "@/api/agent-tasks";
import { issuesApi } from "@/api/issues";
import { workflowDefinitionsApi } from "@/api/workflow-definitions";
import { agentsApi } from "@/api/agents";
import { AGENT_TASK_STATUS_LABEL, agentTaskStatusVariant } from "@/lib/agent-task-meta";

type TaskKind = "agent" | "issue";

/** One row of the unified task list — an agent task or a core issue. */
interface UnifiedRow {
  key: string;
  kind: TaskKind;
  title: string;
  sub: string;
  projectId: string | null;
  status: string;
  statusLabel: string;
  statusVariant: "default" | "outline" | "secondary" | "destructive";
  updatedAt: string;
  lastRunStatus: string | null;
  lastRunAt: string | null;
  href: string;
}

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const diff = Date.now() - then;
  const min = Math.round(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function Tasks() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const { pushToast } = useToastActions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | TaskKind>("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    setBreadcrumbs([{ label: "Tasks" }]);
  }, [setBreadcrumbs]);

  const tasksQuery = useQuery({
    queryKey: ["agentTasks", "list", selectedCompanyId],
    queryFn: () => agentTasksApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const issuesQuery = useQuery({
    queryKey: ["issues", "list", "unified-tasks", selectedCompanyId],
    queryFn: () => issuesApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const tasksView = useQueryView(tasksQuery);
  const tasks = tasksQuery.data ?? [];
  const issues = issuesQuery.data ?? [];

  const { data: projects } = useQuery({ ...companyProjectsQuery(selectedCompanyId!, { includeArchived: true }), enabled: !!selectedCompanyId });
  const { data: workflows } = useQuery({
    queryKey: ["workflowDefinitions", "list", selectedCompanyId],
    queryFn: () => workflowDefinitionsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const { data: agents } = useQuery({
    queryKey: ["agents", "list", selectedCompanyId],
    queryFn: () => agentsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });

  const projectName = useMemo(() => new Map((projects ?? []).map(project => [project.id, project.name])), [projects]);

  const createMutation = useMutation({
    mutationFn: (payload: Parameters<typeof agentTasksApi.create>[1]) => agentTasksApi.create(selectedCompanyId!, payload),
    onSuccess: async task => {
      await queryClient.invalidateQueries({ queryKey: ["agentTasks", "list", selectedCompanyId] });
      setCreateOpen(false);
      pushToast({ title: "Task created", body: `${task.title} created as a draft.`, tone: "success" });
      navigate(`/agent-tasks/${task.id}`);
    },
    onError: error => pushToast({ title: "Create failed", body: describeError(error, { action: "create the task" }).body, tone: "error" }),
  });

  const rows = useMemo<UnifiedRow[]>(() => {
    const agentRows: UnifiedRow[] = tasks.map(task => ({
      key: `agent:${task.id}`,
      kind: "agent",
      title: task.title,
      sub: task.jiraKey ? task.jiraKey : `Spec v${task.version}`,
      projectId: task.projectId ?? null,
      status: task.status,
      statusLabel: AGENT_TASK_STATUS_LABEL[task.status],
      statusVariant: agentTaskStatusVariant(task.status),
      updatedAt: task.updatedAt,
      lastRunStatus: task.lastRunStatus ?? null,
      lastRunAt: task.lastRunAt ?? null,
      href: `/agent-tasks/${task.id}`,
    }));
    const issueRows: UnifiedRow[] = issues.map(issue => ({
      key: `issue:${issue.id}`,
      kind: "issue",
      title: issue.title ?? "Untitled",
      sub: issue.identifier ?? issue.id,
      projectId: issue.projectId ?? null,
      status: issue.status ?? "",
      statusLabel: (issue.status ?? "").replace(/_/g, " "),
      statusVariant: "outline",
      updatedAt: issue.updatedAt ? new Date(issue.updatedAt).toISOString() : "",
      lastRunStatus: null,
      lastRunAt: null,
      href: `/issues/${issue.id}`,
    }));
    return [...agentRows, ...issueRows].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  }, [tasks, issues]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter(row => {
      if (kindFilter !== "all" && row.kind !== kindFilter) return false;
      if (projectFilter !== "all" && (row.projectId ?? "") !== projectFilter) return false;
      if (!term) return true;
      return `${row.title} ${row.sub} ${row.statusLabel}`.toLowerCase().includes(term);
    });
  }, [rows, search, kindFilter, projectFilter]);

  if (!selectedCompanyId) {
    return <EmptyState placement="upper" icon={ListChecks} message="Select an organization to view tasks." />;
  }
  if (tasksQuery.isLoading || tasksView.kind === "reconnecting") {
    return <PageSkeleton variant="issues-list" />;
  }

  const agentCount = tasks.length;
  const issueCount = issues.length;

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
          <p className="text-sm text-muted-foreground">All work in one place — agent tasks and issues across your projects and workflows.</p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="mr-1 h-4 w-4" />
          Create task
        </Button>
      </div>

      {tasksView.kind === "error" ? (
        <QueryErrorState error={tasksView.error} action="load tasks" onRetry={tasksView.retry} retrying={tasksView.isFetching} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        <Card interactive onClick={() => setKindFilter("all")}>
          <CardContent className="py-2">
            <div className="text-xs text-muted-foreground">All tasks</div>
            <div className="text-2xl font-semibold">{agentCount + issueCount}</div>
          </CardContent>
        </Card>
        <Card interactive onClick={() => setKindFilter(current => (current === "agent" ? "all" : "agent"))}>
          <CardContent className="py-2">
            <div className="text-xs text-muted-foreground">Agent tasks</div>
            <div className="text-2xl font-semibold">{agentCount}</div>
          </CardContent>
        </Card>
        <Card interactive onClick={() => setKindFilter(current => (current === "issue" ? "all" : "issue"))}>
          <CardContent className="py-2">
            <div className="text-xs text-muted-foreground">Issues</div>
            <div className="text-2xl font-semibold">{issueCount}</div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input className="max-w-xs" placeholder="Search task, ID, title…" value={search} onChange={event => setSearch(event.target.value)} />
        <NativeSelect className="w-40" aria-label="Filter by kind" value={kindFilter} onChange={event => setKindFilter(event.target.value as "all" | TaskKind)}>
          <option value="all">All kinds</option>
          <option value="agent">Agent tasks</option>
          <option value="issue">Issues</option>
        </NativeSelect>
        <NativeSelect className="w-48" aria-label="Filter by project" value={projectFilter} onChange={event => setProjectFilter(event.target.value)}>
          <option value="all">All projects</option>
          {(projects ?? []).map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </NativeSelect>
      </div>

      {filtered.length === 0 ? (
        <EmptyState placement="upper" message="No tasks match this view." action="Create task" onAction={() => setCreateOpen(true)} />
      ) : (
        <Card>
          <CardContent className="px-0 py-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Task</th>
                    <th className="px-4 py-2 font-medium">Kind</th>
                    <th className="px-4 py-2 font-medium">Project</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">Last run</th>
                    <th className="px-4 py-2 font-medium">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(row => (
                    <TaskRow
                      key={row.key}
                      row={row}
                      projectLabel={row.projectId ? projectName.get(row.projectId) ?? "—" : "—"}
                      onOpen={() => navigate(row.href)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {createOpen ? (
        <CreateAgentTaskDialog
          projects={(projects ?? []).map(project => ({ id: project.id, name: project.name }))}
          workflows={(workflows ?? []).map(workflow => ({ id: workflow.id, name: workflow.name, taskType: workflow.taskType }))}
          agents={(agents ?? []).map(agent => ({ id: agent.id, name: agent.name, role: agent.role }))}
          pending={createMutation.isPending}
          onClose={() => setCreateOpen(false)}
          onSubmit={payload => createMutation.mutate(payload)}
        />
      ) : null}
    </div>
  );
}

function TaskRow({
  row,
  projectLabel,
  onOpen,
}: {
  row: UnifiedRow;
  projectLabel: string;
  onOpen: () => void;
}) {
  return (
    <tr className="cursor-pointer border-b border-border last:border-0 hover:bg-accent/40" onClick={onOpen}>
      <td className="px-4 py-2.5">
        <div className="text-xs font-medium text-primary">{row.sub}</div>
        <div className="font-medium">{row.title}</div>
      </td>
      <td className="px-4 py-2.5">
        <Badge variant={row.kind === "agent" ? "secondary" : "outline"}>{row.kind === "agent" ? "Agent task" : "Issue"}</Badge>
      </td>
      <td className="px-4 py-2.5 text-muted-foreground">{projectLabel}</td>
      <td className="px-4 py-2.5">
        <Badge variant={row.statusVariant}>{row.statusLabel}</Badge>
      </td>
      <td className="px-4 py-2.5">
        {row.lastRunStatus ? (
          <div className="flex flex-col">
            <Badge variant={runStatusVariant(row.lastRunStatus)}>{row.lastRunStatus.replace(/_/g, " ")}</Badge>
            {row.lastRunAt ? <span className="mt-0.5 text-xs text-muted-foreground">{relativeTime(row.lastRunAt)}</span> : null}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{row.kind === "agent" ? "Not run" : "—"}</span>
        )}
      </td>
      <td className="px-4 py-2.5 text-xs text-muted-foreground">{relativeTime(row.updatedAt)}</td>
    </tr>
  );
}

function runStatusVariant(status: string): "default" | "outline" | "secondary" | "destructive" {
  if (status === "completed") return "default";
  if (status === "failed") return "destructive";
  if (status === "running" || status === "queued") return "secondary";
  return "outline";
}

