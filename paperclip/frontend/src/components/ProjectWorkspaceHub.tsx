import "../workspace-hub.css";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, RefreshCw, ShieldCheck } from "lucide-react";
import type { Project } from "@paperclipai/shared";
import { useLocation, useNavigate, Link } from "@/lib/router";
import { workspaceHubApi, type WorkspaceHubSummary } from "@/api/workspace-hub";
import { projectsApi } from "@/api/projects";
import { describeError } from "@/api/errors";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { StatusBadge } from "./StatusBadge";
import { ProjectWorkspaceProfiles } from "./ProjectWorkspaceProfiles";
import { WorkspaceEffectiveContext } from "./WorkspaceEffectiveContext";
import { AddProjectRepositoryButton } from "./AddProjectRepositoryDialog";

const SECTIONS = [["resources", "Resources"], ["repositories", "Repositories"], ["components", "Components"], ["sources", "Data Sources"], ["context", "Context"], ["environments", "Environments"], ["skills", "Skills"], ["quality", "Quality"], ["policies", "Policies"], ["history", "History"]] as const;
export function useWorkspaceHub(project: Project) {
  return useQuery({queryKey: ["workspaceHub", project.id], queryFn: () => workspaceHubApi.summary(project.id, project.companyId), refetchInterval: query => query.state.data?.runs.some(run => ["queued", "running"].includes(run.status)) ? 3000 : false});
}
function LoadingError({query}: {query: ReturnType<typeof useWorkspaceHub>}) {
  return query.isError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 p-4 text-sm"><p>{describeError(query.error, {action: "load project workspace"}).body}</p><Button size="sm" variant="outline" onClick={() => query.refetch()}>Retry</Button></div> : !query.data ? <div aria-busy="true" className="h-48 animate-pulse rounded-lg bg-muted"/> : null;
}
const ACTIVITY_LABELS: Record<string,string> = {
  "project.workspace_profile_draft_updated":"Workspace draft updated",
  "project.workspace_change_requested":"Configuration submitted for review",
  "project.workspace_change_reviewed":"Review decision recorded",
  "project.workspace_profile_published":"Workspace baseline published",
  "project.workspace_rollback_drafted":"Rollback draft created",
  "project.workspace_version_revoked":"Workspace version revoked",
  "project.execution_evidence_accepted":"Evidence accepted and task completed",
};
function ActivityList({activity}: {activity: WorkspaceHubSummary["activity"]}) {
  return activity.length ? <ol className="divide-y divide-border">{activity.map(event => <li key={event.id} className="py-3"><p className="text-sm">{ACTIVITY_LABELS[event.action] ?? event.action.replace(/^project\./, "").replace(/_/g, " ")}</p><p className="mt-1 break-all text-xs text-muted-foreground">{new Date(event.createdAt).toLocaleString("en-US")} · {event.actorType === "agent" ? "Agent" : "User"} {event.actorId.replace(/^user:/, "").slice(0,8)}</p></li>)}</ol> : <p className="py-5 text-sm text-muted-foreground">No project activity recorded yet.</p>;
}
export function ProjectHubOverview({project, onNavigate}: {project: Project; onNavigate: (tab: string) => void}) {
  const query = useWorkspaceHub(project);
  const profiles = useQuery({queryKey: ["projectWorkspaceProfiles", project.id], queryFn: () => projectsApi.listWorkspaceProfiles(project.id, project.companyId)});
  if (!query.data) return <LoadingError query={query}/>;
  const data = query.data;
  const profile = (profiles.data ?? []).find(item => item.isPrimary) ?? profiles.data?.[0];
  const resources = profile?.publishedConfig?.hub?.resources ?? [];
  const publishedVersionId = data.profiles.find(item => item.id === profile?.id)?.publishedVersionId;
  const revoked = !!publishedVersionId && data.revokedVersionIds.includes(publishedVersionId);
  const open = data.tasks.filter(task => ["running", "ready", "needs_input"].includes(task.status));
  const review = data.tasks.filter(task => task.status === "needs_review");
  const active = data.runs.filter(run => ["queued", "running"].includes(run.status));
  return <div className="space-y-5"><LoadingError query={query}/>
    {review.length ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-accent/50 p-4"><div><p className="font-semibold">{review.length} {review.length === 1 ? "task" : "tasks"} awaiting review.</p><p className="mt-1 text-sm text-muted-foreground">Review the evidence and decide the next step before integrating results.</p></div><Button variant="outline" onClick={() => onNavigate("list")}>View tasks<ArrowRight className="size-4"/></Button></div> : null}
    <div className="grid overflow-hidden rounded-xl border border-border bg-card sm:grid-cols-2 lg:grid-cols-4">{[{label: "Open tasks", value: open.length, detail: "Among the 200 most recently updated tasks", tab: "list"}, {label: "Active executions", value: active.length, detail: "Queued and running executions", tab: "executions"}, {label: "Awaiting review", value: review.length, detail: "Human review required before completion", tab: "list"}, {label: "Workspace baseline", value: profile?.currentPublishedVersion ? `v${profile.currentPublishedVersion}` : "Unpublished", detail: profile?.publishedConfig?.name ?? "Create a profile to define the baseline", tab: "workspace-profiles"}].map(item => <button key={item.label} className="space-y-2 border-b border-border p-5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring sm:border-r" onClick={() => onNavigate(item.tab)}><p className="text-sm text-muted-foreground">{item.label}</p><p className="text-2xl font-semibold tabular-nums">{item.value}</p><p className="text-xs text-muted-foreground">{item.detail}</p></button>)}</div>
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-5"><section className="overflow-hidden rounded-xl border border-border bg-card"><div className="flex items-center justify-between gap-3 border-b border-border p-4"><h3 className="font-semibold">Recent executions</h3><Button size="sm" variant="outline" onClick={() => onNavigate("executions")}>View runs<ArrowRight className="size-4"/></Button></div><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-muted/40 text-xs text-muted-foreground"><tr><th className="p-3">Task</th><th className="p-3">Status</th><th className="p-3">Execution</th></tr></thead><tbody>{data.runs.slice(0, 8).map(run => <tr key={run.id}><td className="border-t border-border p-3"><Link to={`/agent-tasks/${run.taskId}`} className="font-medium hover:underline">{run.title}</Link></td><td className="border-t border-border p-3"><StatusBadge status={run.status}/></td><td className="border-t border-border p-3 font-mono text-xs">{run.id.slice(0, 8)}</td></tr>)}</tbody></table>{!data.runs.length ? <p className="p-6 text-sm text-muted-foreground">No executions yet. Select a task to check its context and start.</p> : null}</div></section><section className="rounded-xl border border-border bg-card p-5"><div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-semibold">Project activity</h3><Button size="sm" variant="ghost" onClick={() => onNavigate("activity")}>View all<ArrowRight className="size-4"/></Button></div><ActivityList activity={data.activity.slice(0, 5)}/></section></div>
      <div className="space-y-5"><section className="space-y-4 rounded-xl border border-border bg-card p-5"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Workspace baseline</h3><Badge variant="outline">{revoked ? "Revoked" : profile?.currentPublishedVersion ? "Published" : "No baseline"}</Badge></div><p className="text-3xl font-semibold">{profile?.currentPublishedVersion ? `v${profile.currentPublishedVersion}` : "—"}</p>{revoked ? <p role="status" className="text-sm text-destructive">This baseline has been revoked. Publish an approved version and resolve a new context before starting.</p> : null}<p className="text-sm text-muted-foreground">{resources.length} {resources.length === 1 ? "resource" : "resources"} · {resources.filter(resource => resource.status === "verified").length} metadata verified</p><p className="text-sm text-muted-foreground">{profile?.draftConfig ? `Draft r${profile.draftRevision} available; existing runs keep their pinned baseline.` : "Configuration changes apply to new runs after publication."}</p><Button variant="outline" onClick={() => onNavigate("workspace-profiles")}>Manage workspace<ArrowRight className="size-4"/></Button></section><section className="space-y-4 rounded-xl border border-border bg-card p-5"><h3 className="font-semibold">Execution scope</h3><p className="text-sm text-muted-foreground">Local pilot · auth epoch {data.authEpoch}. Separate directories isolate files between runs. Filesystem permissions and external credentials require a verified gateway or sandbox.</p><Button size="sm" variant="outline" onClick={() => onNavigate("workspace-profiles")}><ShieldCheck className="size-4"/>View policies and context</Button></section></div>
    </div><p className="text-xs text-muted-foreground">Backend data · updated {new Date(data.observedAt).toLocaleTimeString("en-US")}.</p>
  </div>;
}

export function ProjectWorkspaceHub({project, planning = false}: {project: Project; planning?: boolean}) {
  const location = useLocation(); const navigate = useNavigate();
  const requested = new URLSearchParams(location.search).get("section");
  const section = planning ? "planning" : SECTIONS.some(([key]) => key === requested) ? requested! : "resources";
  return <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[12rem_minmax(0,1fr)]">{!planning ? <nav aria-label="Workspace sections" className="hub-subnav flex gap-1 overflow-x-auto rounded-xl p-2 lg:flex-col">{SECTIONS.map(([key, label]) => <button type="button" key={key} aria-current={section === key ? "page" : undefined} className="whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" onClick={() => {const params = new URLSearchParams(location.search); params.set("section", key); navigate(`${location.pathname}?${params}`);}}>{label}</button>)}</nav> : <div className="space-y-3 rounded-xl border border-border p-4"><h3 className="font-semibold">Spec & Planning</h3><p className="text-sm text-muted-foreground">Store briefs, PRDs, architecture documents, and stories as versioned documents in the baseline.</p><p className="text-xs text-muted-foreground">Story Compiler and collaborative editing are not integrated. Drafts do not automatically create tasks.</p></div>}
    <div className="min-w-0 space-y-5">{section === "context" ? <WorkspaceEffectiveContext projectId={project.id} companyId={project.companyId}/> : null}{section === "repositories" ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4"><p className="text-sm text-muted-foreground">Directories and repositories are project resources within the logical workspace.</p><AddProjectRepositoryButton project={project}/></div> : null}<ProjectWorkspaceProfiles project={project} section={section}/></div>
  </div>;
}
export function ProjectHubExecutions({project}: {project: Project}) {
  const query = useWorkspaceHub(project);
  return <section className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-lg font-semibold">Executions</h3><p className="text-sm text-muted-foreground">The project's 50 most recent runs. Open a task to inspect its graph, context, and evidence.</p></div><Button variant="outline" size="sm" onClick={() => query.refetch()}><RefreshCw className="size-4"/>Refresh</Button></div><LoadingError query={query}/><div className="overflow-x-auto rounded-xl border border-border"><table className="w-full text-left text-sm"><thead className="bg-muted/40"><tr><th className="p-3">Task / run</th><th className="p-3">Status</th><th className="p-3">Started</th><th className="p-3">Result</th></tr></thead><tbody>{query.data?.runs.map(run => <tr key={run.id}><td className="border-t border-border p-3"><Link to={`/agent-tasks/${run.taskId}`} className="font-medium hover:underline">{run.title}</Link><p className="font-mono text-xs text-muted-foreground">{run.id.slice(0, 8)}</p></td><td className="border-t border-border p-3"><StatusBadge status={run.status}/></td><td className="border-t border-border p-3 text-xs">{run.startedAt ? new Date(run.startedAt).toLocaleString("en-US") : "Queued"}</td><td className="max-w-sm break-words border-t border-border p-3 text-xs text-muted-foreground">{run.error ?? (run.finishedAt ? new Date(run.finishedAt).toLocaleString("en-US") : "Pending")}</td></tr>)}</tbody></table>{query.data && !query.data.runs.length ? <p className="p-6 text-sm text-muted-foreground">No runs in this project yet.</p> : null}</div></section>;
}
export function ProjectHubActivity({project}: {project: Project}) {
  const query = useWorkspaceHub(project);
  return <section className="space-y-4"><h3 className="text-lg font-semibold">Activity and integrations</h3><LoadingError query={query}/>{query.data ? <><ActivityList activity={query.data.activity}/><h4 className="pt-4 font-semibold">Compatibility matrix</h4><p className="text-sm text-muted-foreground">Capabilities available in this checkout. Unsupported or unverified capabilities cannot bypass execution blockers.</p><ul className="divide-y divide-border">{query.data.capabilities.map(capability => <li key={capability.id} className="space-y-2 py-3"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm">{capability.id}</span><Badge variant="outline">{capability.status}</Badge></div><p className="text-sm text-muted-foreground">{capability.evidence}</p></li>)}</ul></> : null}</section>;
}
