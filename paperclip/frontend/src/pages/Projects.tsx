import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Project } from "@paperclipai/shared";
import { PROJECT_STATUSES } from "@paperclipai/shared";
import { FolderKanban, LayoutGrid, List as ListIcon, Pencil, Search, ArrowRight, Activity, CheckSquare, Boxes } from "lucide-react";
import { useCompany } from "../context/CompanyContext";
import { useDialogActions } from "../context/DialogContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { ProjectTile } from "../components/ProjectTile";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState } from "../components/EmptyState";
import { PageSkeleton } from "../components/PageSkeleton";
import { QueryErrorState, useQueryView } from "../components/QueryView";
import { formatNumber, formatProjectBudget, projectUrl } from "../lib/utils";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Link, useNavigate } from "@/lib/router";
import { Hexagon } from "lucide-react";

const STATUS_LABEL: Record<string, string> = {
  backlog: "Backlog",
  planned: "Planned",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
};

function StatCard({ icon, label, value, tone }: { icon: ReactNode; label: string; value: number; tone?: "green" }) {
  return (
    <div className="flex items-center gap-3 p-4">
      <div className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${tone === "green" ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-primary/10 text-primary"}`}>{icon}</div>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-mono text-2xl font-semibold tabular-nums">{formatNumber(value)}</p>
      </div>
    </div>
  );
}

function ProjectCard({ project, onEdit }: { project: Project; onEdit: () => void }) {
  const tasks = project.taskCount ?? 0;
  const workspaces = project.workspaces?.length ?? 0;
  return (
    <Card className="group flex flex-col gap-4 p-4 transition-colors hover:border-primary/40">
      <div className="flex items-start gap-3">
        <ProjectTile color={project.color ?? null} icon={project.icon ?? null} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">{project.urlKey}</div>
          <Link to={projectUrl(project)} className="block truncate text-base font-semibold hover:underline">{project.name}</Link>
        </div>
        <button type="button" onClick={onEdit} aria-label="Edit project" className="rounded-md p-1.5 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100">
          <Pencil className="size-4" />
        </button>
      </div>
      <div className="flex items-center justify-between gap-2">
        <StatusBadge status={project.status} />
        {project.budget && <span className="text-xs text-muted-foreground">{formatProjectBudget(project.budget)}</span>}
      </div>
      <p className="line-clamp-2 min-h-[2.5rem] text-sm text-muted-foreground">{project.description?.trim() || "No description."}</p>
      <div className="grid grid-cols-2 gap-3 border-t pt-3 text-sm">
        <div><div className="font-mono text-lg font-semibold tabular-nums">{formatNumber(tasks)}</div><div className="text-xs text-muted-foreground">Tasks</div></div>
        <div><div className="font-mono text-lg font-semibold tabular-nums">{formatNumber(workspaces)}</div><div className="text-xs text-muted-foreground">Workspaces</div></div>
      </div>
      <div className="flex items-center justify-end border-t pt-3">
        <Link to={projectUrl(project)} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">Open project <ArrowRight className="size-4" /></Link>
      </div>
    </Card>
  );
}

export function Projects() {
  const { selectedCompanyId } = useCompany();
  const { openNewProject } = useDialogActions();
  const { setBreadcrumbs } = useBreadcrumbs();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [view, setView] = useState<"grid" | "list">("grid");

  useEffect(() => {
    setBreadcrumbs([{ label: "Projects" }]);
  }, [setBreadcrumbs]);

  const projectsQuery = useQuery({
    ...companyProjectsQuery(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const { data: allProjects, isLoading } = projectsQuery;
  const projectsView = useQueryView(projectsQuery);
  const projects = useMemo(() => allProjects ?? [], [allProjects]);

  const filtered = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return projects.filter((project) => {
      if (status !== "all" && project.status !== status) return false;
      const text = `${project.name} ${project.urlKey} ${project.description ?? ""}`.toLocaleLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [projects, query, status]);

  const stats = useMemo(() => ({
    total: projects.length,
    active: projects.filter((p) => p.status === "in_progress").length,
    tasks: projects.reduce((sum, p) => sum + (p.taskCount ?? 0), 0),
    workspaces: projects.reduce((sum, p) => sum + (p.workspaces?.length ?? 0), 0),
  }), [projects]);

  if (!selectedCompanyId) {
    return <EmptyState icon={Hexagon} message="Select an organization to view projects." />;
  }
  if (isLoading || projectsView.kind === "reconnecting") {
    return <PageSkeleton variant="list" />;
  }
  if (projectsView.kind === "error") {
    return (
      <QueryErrorState size="page" error={projectsView.error} action="load projects" onRetry={projectsView.retry} retrying={projectsView.isFetching} />
    );
  }

  return (
    <div className="space-y-5">
      {/* Stat cards */}
      <Card className="grid grid-cols-2 divide-x divide-y divide-border p-0 sm:grid-cols-4 sm:divide-y-0">
        <StatCard icon={<FolderKanban className="size-5" />} label="Total projects" value={stats.total} />
        <StatCard icon={<Activity className="size-5" />} label="In progress" value={stats.active} tone="green" />
        <StatCard icon={<CheckSquare className="size-5" />} label="Tasks" value={stats.tasks} />
        <StatCard icon={<Boxes className="size-5" />} label="Workspaces" value={stats.workspaces} />
      </Card>

      {/* All projects */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">All projects</h2>
          <p className="text-sm text-muted-foreground">Browse and manage project workspaces in your organization.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">{filtered.length} of {projects.length} projects</span>
          <Button onClick={openNewProject}>Create project</Button>
        </div>
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input aria-label="Search projects" placeholder="Search project name, key or description…" value={query} className="pl-9" onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select aria-label="Status" className="h-9 rounded-md border bg-background px-3 text-sm" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All statuses</option>
          {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>)}
        </select>
        <div className="flex overflow-hidden rounded-md border">
          <Button size="sm" variant={view === "grid" ? "secondary" : "ghost"} className="rounded-none" onClick={() => setView("grid")}><LayoutGrid className="size-4" />Grid</Button>
          <Button size="sm" variant={view === "list" ? "secondary" : "ghost"} className="rounded-none" onClick={() => setView("list")}><ListIcon className="size-4" />List</Button>
        </div>
      </div>

      {/* Results */}
      {projects.length === 0 ? (
        <EmptyState icon={Hexagon} message="No projects yet." action="Create project" hideActionIcon onAction={openNewProject} />
      ) : filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground">No projects match your search.</p>
      ) : view === "grid" ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((project) => (
            <ProjectCard key={project.id} project={project} onEdit={() => navigate(`${projectUrl(project)}/configuration`)} />
          ))}
        </div>
      ) : (
        <Card className="block overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>{["Project", "Status", "Tasks", "Workspaces", "Budget", ""].map((h) => <th key={h} className="whitespace-nowrap p-3 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {filtered.map((project) => (
                  <tr key={project.id} className="border-t hover:bg-muted/30">
                    <td className="p-3">
                      <div className="flex items-center gap-3">
                        <ProjectTile color={project.color ?? null} icon={project.icon ?? null} size="sm" />
                        <div className="min-w-0">
                          <Link to={projectUrl(project)} className="font-medium hover:underline">{project.name}</Link>
                          <div className="text-xs text-muted-foreground">{project.urlKey}</div>
                        </div>
                      </div>
                    </td>
                    <td className="p-3"><StatusBadge status={project.status} /></td>
                    <td className="p-3 font-mono tabular-nums">{formatNumber(project.taskCount ?? 0)}</td>
                    <td className="p-3 font-mono tabular-nums">{formatNumber(project.workspaces?.length ?? 0)}</td>
                    <td className="p-3 text-xs text-muted-foreground">{project.budget ? formatProjectBudget(project.budget) : "—"}</td>
                    <td className="p-3 text-right">
                      <Link to={projectUrl(project)} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">Open <ArrowRight className="size-4" /></Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
