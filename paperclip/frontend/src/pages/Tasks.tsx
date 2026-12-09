import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, Plus, Search, X } from "lucide-react";
import { useNavigate } from "@/lib/router";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useToastActions } from "@/context/ToastContext";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { Button } from "@/components/ui/button";
import { TaskTable, type TaskTableRow } from "@/components/TaskTable";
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
import { AGENT_TASK_STATUS_LABEL } from "@/lib/agent-task-meta";

type TaskKind = "agent" | "issue";

export function Tasks() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const { pushToast } = useToastActions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | TaskKind>("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    setBreadcrumbs([{ label: "Tasks" }]);
  }, [setBreadcrumbs]);

  const tasksQuery = useQuery({
    queryKey: ["agentTasks", "list", selectedCompanyId],
    queryFn: () => agentTasksApi.listAll(selectedCompanyId!),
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

  const rows = useMemo<TaskTableRow[]>(() => {
    const agentRows: TaskTableRow[] = tasks.map(task => ({
      key: `agent:${task.id}`,
      kind: "agent",
      title: task.title,
      sub: task.jiraKey ? task.jiraKey : `Spec v${task.version}`,
      projectId: task.projectId ?? null,
      status: task.status,
      statusLabel: AGENT_TASK_STATUS_LABEL[task.status],
      updatedAt: task.updatedAt,
      lastRunStatus: task.lastRunStatus ?? null,
      lastRunAt: task.lastRunAt ?? null,
      href: `/agent-tasks/${task.id}`,
    }));
    const issueRows: TaskTableRow[] = issues.map(issue => ({
      key: `issue:${issue.id}`,
      kind: "issue",
      title: issue.title ?? "Untitled",
      sub: issue.identifier ?? issue.id,
      projectId: issue.projectId ?? null,
      status: issue.status ?? "",
      statusLabel: (issue.status ?? "").replace(/_/g, " ").replace(/\b\w/g, char => char.toUpperCase()),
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
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      if (!term) return true;
      return `${row.title} ${row.sub} ${row.statusLabel}`.toLowerCase().includes(term);
    });
  }, [rows, search, kindFilter, projectFilter, statusFilter]);

  if (!selectedCompanyId) {
    return <EmptyState placement="upper" icon={ListChecks} message="Select an organization to view tasks." />;
  }
  if (tasksQuery.isLoading || issuesQuery.isLoading || tasksView.kind === "reconnecting") {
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

      {issuesQuery.isError ? <QueryErrorState error={issuesQuery.error} action="load issues" onRetry={() => void issuesQuery.refetch()} retrying={issuesQuery.isFetching}/> : null}
      <section className="overflow-hidden rounded-lg border border-border bg-background" aria-label="Task collection">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Task kind">
            {([{value:"all",label:"All tasks",count:agentCount+issueCount},{value:"agent",label:"Agent tasks",count:agentCount},{value:"issue",label:"Issues",count:issueCount}] as const).map(item => <Button key={item.value} size="sm" variant={kindFilter===item.value?"secondary":"ghost"} aria-pressed={kindFilter===item.value} onClick={()=>setKindFilter(item.value)}>{item.label}<span className="ml-1 rounded bg-background/70 px-1.5 py-0.5 text-[11px] tabular-nums">{item.count}</span></Button>)}
          </div>
          <p className="text-xs text-muted-foreground">Across all projects</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative w-full sm:max-w-xs"><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"/><Input type="search" aria-label="Search tasks" className="pl-9" placeholder="Search by title or task ID…" value={search} onChange={event=>setSearch(event.target.value)}/></div>
          <NativeSelect className="w-full sm:w-48" aria-label="Filter by project" value={projectFilter} onChange={event=>setProjectFilter(event.target.value)}><option value="all">All projects</option>{(projects??[]).map(project=><option key={project.id} value={project.id}>{project.name}</option>)}</NativeSelect>
          <NativeSelect className="w-full sm:w-44" aria-label="Filter by status" value={statusFilter} onChange={event=>setStatusFilter(event.target.value)}><option value="all">All statuses</option>{[...new Map(rows.map(row=>[row.status,row.statusLabel])).entries()].sort((a,b)=>a[1].localeCompare(b[1])).map(([value,label])=><option key={value} value={value}>{label}</option>)}</NativeSelect>
          {search||projectFilter!=="all"||statusFilter!=="all"||kindFilter!=="all"?<Button variant="ghost" size="sm" onClick={()=>{setSearch("");setProjectFilter("all");setStatusFilter("all");setKindFilter("all");}}><X className="size-3.5"/>Clear filters</Button>:null}
        </div>
        <TaskTable rows={filtered} projectNames={projectName} filterKey={JSON.stringify([selectedCompanyId,search,kindFilter,projectFilter,statusFilter])} loading={tasksQuery.isFetching||issuesQuery.isFetching} onClear={()=>{setSearch("");setProjectFilter("all");setStatusFilter("all");setKindFilter("all");}} onCreate={()=>setCreateOpen(true)}/>
      </section>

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

