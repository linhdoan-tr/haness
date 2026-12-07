import {useShowAgentCreatedTasks} from "../hooks/useShowAgentCreatedTasks";
import {AddProjectRepositoryButton} from "../components/AddProjectRepositoryDialog";
import {configurationWarningMessages} from "../lib/configuration-warnings";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {Link, Navigate, useLocation, useNavigate, useParams} from "@/lib/router";
import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {type BudgetPolicySummary, isUuidLike, PROJECT_COLORS, PROJECT_ICON_NAMES} from "@paperclipai/shared";
import {budgetsApi} from "../api/budgets";
import {executionWorkspacesApi} from "../api/execution-workspaces";
import {instanceSettingsApi} from "../api/instanceSettings";
import {projectsApi} from "../api/projects";
import {issuesApi} from "../api/issues";
import {agentTasksApi} from "../api/agent-tasks";
import {workflowDefinitionsApi} from "../api/workflow-definitions";
import {describeError} from "../api/errors";
import {agentsApi} from "../api/agents";
import {heartbeatsApi} from "../api/heartbeats";
import {assetsApi} from "../api/assets";
import {usePanel} from "../context/PanelContext";
import {useCompany} from "../context/CompanyContext";
import {useToastActions} from "../context/ToastContext";
import {useBreadcrumbs} from "../context/BreadcrumbContext";
import {queryKeys} from "../lib/queryKeys";
import {
    type ProjectConfigFieldKey,
    type ProjectFieldSaveState,
    ProjectProperties
} from "../components/ProjectProperties";
import {InlineEditor} from "../components/InlineEditor";
import {ProjectTile} from "../components/ProjectTile";
import {BudgetPolicyCard} from "../components/BudgetPolicyCard";
import {IssuesList} from "../components/IssuesList";
import {PageSkeleton} from "../components/PageSkeleton";
import {QueryErrorState, useQueryView} from "../components/QueryView";
import {PageTabBar} from "../components/PageTabBar";
import {ProjectWorkspacesContent} from "../components/ProjectWorkspacesContent";
import {SummarySlotCard} from "../components/SummarySlotCard";
import {MembershipAction} from "../components/MembershipAction";
import {useCoordinatorWorkspaceEnabled} from "../hooks/useCoordinatorWorkspaceEnabled";
import {StarToggle} from "../components/StarToggle";
import {buildProjectWorkspaceSummaries} from "../lib/project-workspaces-tab";
import {collectLiveIssueIds} from "../lib/liveIssueIds";
import {projectRouteRef} from "../lib/utils";
import {PROJECT_ICONS} from "../lib/project-icons";
import {usePublishSharedQueryData, useSharedPollingQuery} from "../hooks/useSharedPolling";
import {Input} from "@/components/ui/input";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {cn} from "@/lib/utils";
import {Tabs} from "@/components/ui/tabs";
import {PluginLauncherOutlet} from "@/plugins/launchers";
import {PluginSlotMount, PluginSlotOutlet, usePluginSlots} from "@/plugins/slots";
import {
    isStarred,
    resourceMembershipState,
    useResourceMembershipMutation,
    useResourceMemberships,
} from "../hooks/useResourceMemberships";
import {useUpdateIssueMutation} from "../hooks/useUpdateIssueMutation";
import {companyProjectsQuery} from "@/lib/company-projects-query";
import type {ReactNode} from "react";
import type {Project} from "@paperclipai/shared";
import {Activity, ArrowLeft, ArrowRight, CheckSquare, GitBranch, Plus, Users, Wallet} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Card, CardContent} from "@/components/ui/card";
import {Badge} from "@/components/ui/badge";
import {EmptyState} from "../components/EmptyState";
import {CreateAgentTaskDialog} from "../components/CreateAgentTaskDialog";
import {AGENT_TASK_STATUS_LABEL, agentTaskStatusVariant} from "../lib/agent-task-meta";
import {StatusBadge} from "../components/StatusBadge";
import {ProjectAccessMembers} from "../components/ProjectAccessMembers";
import {formatNumber, formatProjectBudget} from "../lib/utils";
import {authApi} from "@/api/auth";
import {accessApi} from "@/api/access";
import {canManageProjectPrivacy} from "@/lib/issuePrivacy";

const PROJECT_STATUS_LABEL: Record<string, string> = {
    backlog: "Backlog",
    planned: "Planned",
    in_progress: "In progress",
    completed: "Completed",
    cancelled: "Cancelled",
};

function projectStatusLabel(status: string): string {
    return PROJECT_STATUS_LABEL[status] ?? status.replace(/[_-]/g, " ");
}

function accessMemberRole(
    member: {subjectType: string; subjectId: string},
    project: Project,
): string {
    if (member.subjectType === "agent") return "Agent";
    if ([project.personalOwnerUserId, project.privacyOwnerUserId].includes(member.subjectId)) return "Owner";
    return "Person";
}

/* ── Top-level tab types ── */

type ProjectBaseTab = "overview" | "list" | "members" | "plugin-operations" | "workspaces" | "configuration" | "budget";
type ProjectPluginTab = `plugin:${string}`;
type ProjectTab = ProjectBaseTab | ProjectPluginTab;

function isProjectPluginTab(value: string | null): value is ProjectPluginTab {
    return typeof value === "string" && value.startsWith("plugin:");
}

function resolveProjectTab(pathname: string, projectId: string): ProjectTab | null {
    const segments = pathname.split("/").filter(Boolean);
    const projectsIdx = segments.indexOf("projects");
    if (projectsIdx === -1 || segments[projectsIdx + 1] !== projectId) return null;
    const tab = segments[projectsIdx + 2];
    if (tab === "overview") return "overview";
    if (tab === "members") return "members";
    if (tab === "configuration") return "configuration";
    if (tab === "budget") return "budget";
    if (tab === "issues") return "list";
    if (tab === "plugin-operations") return "plugin-operations";
    if (tab === "workspaces") return "workspaces";
    return null;
}

/* ── Combined icon + color picker popover (PAP-72 / PAP-68 part 4) ── */

const DEFAULT_PROJECT_ICON = "folder";

function ProjectTilePicker({
                               color,
                               icon,
                               onSelectIcon,
                               onSelectColor,
                           }: {
    color: string | null;
    icon: string | null;
    onSelectIcon: (icon: string) => void;
    onSelectColor: (color: string | null) => void;
}) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");

    const filteredIcons = useMemo(() => {
        const entries = PROJECT_ICON_NAMES.map((name) => [name, PROJECT_ICONS[name]] as const);
        if (!search) return entries;
        const q = search.toLowerCase();
        return entries.filter(([name]) => name.includes(q));
    }, [search]);

    // Keep the popover open across selections so the user can pick both an icon
    // and a color in one pass; reset the search when it closes.
    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setSearch("");
            }}
        >
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className="shrink-0 rounded-lg cursor-pointer hover:ring-2 hover:ring-foreground/20 transition-(--tp-box-shadow)"
                    aria-label="Change project icon and color"
                >
                    <ProjectTile color={color} icon={icon} size="md"/>
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-3" align="start">
                {/* Icon search + grid */}
                <p className="text-xs font-medium text-muted-foreground mb-2">Icon</p>
                <Input
                    placeholder="Search icons..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="mb-2 h-8 text-sm"
                    autoFocus
                />
                <div className="grid grid-cols-7 gap-1 max-h-40 overflow-y-auto">
                    {filteredIcons.map(([name, Icon]) => (
                        <button
                            key={name}
                            type="button"
                            onClick={() => onSelectIcon(name)}
                            className={cn(
                                "flex items-center justify-center h-8 w-8 rounded hover:bg-accent transition-colors",
                                (icon ?? DEFAULT_PROJECT_ICON) === name && "bg-accent ring-1 ring-primary",
                            )}
                            title={name}
                        >
                            <Icon className="h-4 w-4"/>
                        </button>
                    ))}
                    {filteredIcons.length === 0 && (
                        <p className="col-span-7 text-xs text-muted-foreground text-center py-2">No icons match</p>
                    )}
                </div>

                {/* Color swatches */}
                <div className="mt-3 border-t border-border pt-3">
                    <p className="text-xs font-medium text-muted-foreground mb-2">Color</p>
                    <div className="grid grid-cols-5 gap-1.5">
                        {/* Neutral / reset-to-gray option */}
                        <button
                            type="button"
                            onClick={() => onSelectColor(null)}
                            className={`h-6 w-6 cursor-pointer transition-(--tp-transform-box-shadow) duration-150 hover:scale-110 ${
                                color === null
                                    ? "ring-2 ring-foreground ring-offset-1 ring-offset-background rounded-md"
                                    : ""
                            }`}
                            aria-label="Reset to neutral gray"
                            title="Neutral (default)"
                        >
                            <ProjectTile color={null} size="sm"/>
                        </button>
                        {PROJECT_COLORS.map((swatch) => (
                            <button
                                key={swatch}
                                type="button"
                                onClick={() => onSelectColor(swatch)}
                                className={`h-6 w-6 rounded-md cursor-pointer transition-(--tp-transform-box-shadow) duration-150 hover:scale-110 ${
                                    swatch === color
                                        ? "ring-2 ring-foreground ring-offset-1 ring-offset-background"
                                        : "hover:ring-2 hover:ring-foreground/30"
                                }`}
                                style={{backgroundColor: swatch}}
                                aria-label={`Select color ${swatch}`}
                            />
                        ))}
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    );
}

/* ── Tasks tab content (agent tasks for this project) ── */

function projectTaskRelativeTime(iso: string | null | undefined): string {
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

function projectRunStatusVariant(status: string): "default" | "outline" | "secondary" | "destructive" {
    if (status === "completed") return "default";
    if (status === "failed") return "destructive";
    if (status === "running" || status === "queued") return "secondary";
    return "outline";
}

function ProjectIssuesList({projectId, companyId}: { projectId: string; companyId: string }) {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const {pushToast} = useToastActions();
    const [createOpen, setCreateOpen] = useState(false);

    const tasksQuery = useQuery({
        queryKey: ["agentTasks", "list", companyId, projectId],
        queryFn: () => agentTasksApi.list(companyId, {projectId}),
        enabled: !!companyId,
    });
    const tasks = tasksQuery.data ?? [];
    const tasksView = useQueryView(tasksQuery);

    const {data: projects} = useQuery({
        ...companyProjectsQuery(companyId, {includeArchived: true}),
        enabled: !!companyId,
    });
    const {data: workflows} = useQuery({
        queryKey: ["workflowDefinitions", "list", companyId],
        queryFn: () => workflowDefinitionsApi.list(companyId),
        enabled: !!companyId,
    });

    const createMutation = useMutation({
        mutationFn: (payload: Parameters<typeof agentTasksApi.create>[1]) => agentTasksApi.create(companyId, payload),
        onSuccess: async task => {
            // Refresh both the project-scoped list and the global Tasks list.
            await queryClient.invalidateQueries({queryKey: ["agentTasks", "list"]});
            setCreateOpen(false);
            pushToast({title: "Task created", body: `${task.title} created as a draft.`, tone: "success"});
            navigate(`/agent-tasks/${task.id}`);
        },
        onError: error => pushToast({
            title: "Create failed",
            body: describeError(error, {action: "create the task"}).body,
            tone: "error",
        }),
    });

    if (tasksView.kind === "error") return <QueryErrorState error={tasksView.error} action="load project tasks"
                                                            onRetry={tasksView.retry}
                                                            retrying={tasksView.isFetching}/>;

    const createDialog = createOpen ? (
        <CreateAgentTaskDialog
            projects={(projects ?? []).map(project => ({id: project.id, name: project.name}))}
            workflows={(workflows ?? []).map(workflow => ({id: workflow.id, name: workflow.name, taskType: workflow.taskType}))}
            pending={createMutation.isPending}
            lockedProjectId={projectId}
            onClose={() => setCreateOpen(false)}
            onSubmit={payload => createMutation.mutate(payload)}
        />
    ) : null;

    return (
        <div className="min-w-0 max-w-full space-y-4">
            <div className="flex items-center justify-end">
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus className="mr-1 h-4 w-4"/>
                    New Task
                </Button>
            </div>

            {tasks.length === 0 ? (
                <EmptyState placement="upper" message="No tasks in this project yet." action="New Task"
                            onAction={() => setCreateOpen(true)}/>
            ) : (
                <Card>
                    <CardContent className="px-0 py-0">
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                                    <th className="px-4 py-2 font-medium">Task</th>
                                    <th className="px-4 py-2 font-medium">Status</th>
                                    <th className="px-4 py-2 font-medium">Last run</th>
                                    <th className="px-4 py-2 font-medium">Updated</th>
                                </tr>
                                </thead>
                                <tbody>
                                {tasks.map(task => (
                                    <tr key={task.id}
                                        className="cursor-pointer border-b border-border last:border-0 hover:bg-accent/40"
                                        onClick={() => navigate(`/agent-tasks/${task.id}`)}>
                                        <td className="px-4 py-2.5">
                                            <div className="text-xs font-medium text-primary">{task.jiraKey ? task.jiraKey : `Spec v${task.version}`}</div>
                                            <div className="font-medium">{task.title}</div>
                                        </td>
                                        <td className="px-4 py-2.5">
                                            <Badge variant={agentTaskStatusVariant(task.status)}>{AGENT_TASK_STATUS_LABEL[task.status]}</Badge>
                                        </td>
                                        <td className="px-4 py-2.5">
                                            {task.lastRunStatus ? (
                                                <div className="flex flex-col">
                                                    <Badge variant={projectRunStatusVariant(task.lastRunStatus)}>{task.lastRunStatus.replace(/_/g, " ")}</Badge>
                                                    {task.lastRunAt ? <span className="mt-0.5 text-xs text-muted-foreground">{projectTaskRelativeTime(task.lastRunAt)}</span> : null}
                                                </div>
                                            ) : (
                                                <span className="text-xs text-muted-foreground">Not run</span>
                                            )}
                                        </td>
                                        <td className="px-4 py-2.5 text-xs text-muted-foreground">{projectTaskRelativeTime(task.updatedAt)}</td>
                                    </tr>
                                ))}
                                </tbody>
                            </table>
                        </div>
                    </CardContent>
                </Card>
            )}

            {createDialog}
        </div>
    );
}

function ProjectPluginOperationsList({
                                         projectId,
                                         companyId,
                                         pluginKey,
                                     }: {
    projectId: string;
    companyId: string;
    pluginKey: string;
}) {
    const queryClient = useQueryClient();
    const originKindPrefix = `plugin:${pluginKey}`;

    const {data: agents} = useQuery({
        queryKey: queryKeys.agents.list(companyId),
        queryFn: () => agentsApi.list(companyId),
        enabled: !!companyId,
    });
    const {data: projects} = useQuery({
        ...companyProjectsQuery(companyId),
        enabled: !!companyId,
    });
    const liveRunsQueryKey = queryKeys.liveRuns(companyId);
    const sharedLiveRuns = useSharedPollingQuery({
        companyId,
        resourceKey: "live-runs",
        queryKey: liveRunsQueryKey,
        enabled: !!companyId,
        // Event-sourced via LiveUpdatesProvider (issue 9627); no interval poll needed.
        refetchInterval: false,
        leaderOnly: true,
    });
    const {data: liveRuns, dataUpdatedAt: liveRunsUpdatedAt} = useQuery({
        queryKey: liveRunsQueryKey,
        queryFn: () => heartbeatsApi.liveRunsForCompany(companyId),
        enabled: sharedLiveRuns.enabled,
        refetchInterval: sharedLiveRuns.refetchInterval,
    });
    usePublishSharedQueryData(sharedLiveRuns, liveRuns, liveRunsUpdatedAt);
    const issuesQuery = useQuery({
        queryKey: queryKeys.issues.listPluginOperationsByProject(companyId, projectId, originKindPrefix),
        queryFn: () => issuesApi.list(companyId, {projectId, originKindPrefix}),
        enabled: !!companyId && !!projectId,
    });
    const {data: issues} = issuesQuery;
    const issuesView = useQueryView(issuesQuery);
    const liveIssueIds = useMemo(() => collectLiveIssueIds(liveRuns, issues), [issues, liveRuns]);

    const updateIssue = useUpdateIssueMutation({
        companyId,
        invalidateKeys: [
            queryKeys.issues.listPluginOperationsByProject(companyId, projectId, originKindPrefix),
            queryKeys.issues.listByProject(companyId, projectId),
            queryKeys.issues.list(companyId),
        ],
    });

    if (issuesView.kind === "error") return <QueryErrorState error={issuesView.error} action="load project tasks"
                                                             onRetry={issuesView.retry}
                                                             retrying={issuesView.isFetching}/>;

    return (
        <IssuesList
            issues={issues ?? []}
            isLoading={issuesView.kind === "loading" || issuesView.kind === "reconnecting"}
            agents={agents}
            projects={projects}
            liveIssueIds={liveIssueIds}
            projectId={projectId}
            toolbarPresentation="collection"
            viewStateKey={`paperclip:project-plugin-operations-view:${pluginKey}`}
            onUpdateIssue={(id, data) => updateIssue.mutate({id, data})}
        />
    );
}

/* ── Overview tab (new enterprise design, real data) ── */

function OverviewStat({icon, label, value, tone}: {
    icon: ReactNode;
    label: string;
    value: ReactNode;
    tone?: "green";
}) {
    return (
        <div className="flex items-center gap-3 p-4">
            <div
                className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${tone === "green" ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-primary/10 text-primary"}`}>{icon}</div>
            <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="truncate font-mono text-xl font-semibold tabular-nums">{value}</p>
            </div>
        </div>
    );
}

function OverviewSection({title, action, children}: {
    title: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <Card className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{title}</h3>
                {action}
            </div>
            {children}
        </Card>
    );
}

function ProjectOverviewTab({project, companyId, onNavigateTab, budget}: {
    project: Project;
    companyId: string;
    onNavigateTab: (tab: ProjectTab) => void;
    budget: BudgetPolicySummary;
}) {
    const issuesQuery = useQuery({
        queryKey: [...queryKeys.issues.listByProject(companyId, project.id), "overview"],
        queryFn: () => issuesApi.listAll(companyId, {
            projectId: project.id,
            includeRoutineExecutions: true,
            includeAgentCreatedTasks: false,
        }),
        enabled: !!companyId,
    });
    const membersQuery = useQuery({
        queryKey: queryKeys.projects.accessMembers(project.id),
        queryFn: () => projectsApi.listAccessMembers(project.id, companyId),
        enabled: !!companyId,
    });
    const {data: companyMembers} = useQuery({
        queryKey: queryKeys.access.companyMembers(companyId),
        queryFn: () => accessApi.listMembers(companyId),
        enabled: !!companyId,
    });

    const issues = issuesQuery.data ?? [];
    const openCount = issues.filter((issue) => !["done", "cancelled"].includes(issue.status)).length;
    const members = membersQuery.data ?? [];
    const ts = (value: unknown) => new Date((value as string | number | Date) ?? 0).getTime();
    const recent = [...issues].sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt)).slice(0, 6);
    const workspaces = project.workspaces ?? [];
    const decisionOwner = project.decisionOwnerUserId
        ? (companyMembers?.members ?? []).find((member) => member.user?.id === project.decisionOwnerUserId)?.user ?? null
        : null;
    const taskTotal = project.taskCount ?? issues.length;

    return (
        <div className="space-y-5">
            <Card className="grid grid-cols-2 divide-x divide-y divide-border p-0 sm:grid-cols-4 sm:divide-y-0">
                <OverviewStat icon={<CheckSquare className="size-5"/>} label="Tasks" value={formatNumber(taskTotal)}/>
                <OverviewStat icon={<Activity className="size-5"/>} label="Open tasks" value={formatNumber(openCount)}
                              tone="green"/>
                <OverviewStat icon={<Users className="size-5"/>} label="Access members"
                              value={formatNumber(members.length)}/>
                <OverviewStat icon={<Wallet className="size-5"/>} label="Budget"
                              value={project.budget ? formatProjectBudget(project.budget) : "No limit"}/>
            </Card>

            <div className="grid gap-4 lg:grid-cols-5">
                <div className="space-y-4 lg:col-span-3">
                    <OverviewSection
                        title="Recent tasks"
                        action={issues.length > 0 ? (
                            <Button size="sm" variant="ghost" onClick={() => onNavigateTab("list")}>
                                View all <ArrowRight className="size-4"/>
                            </Button>
                        ) : undefined}
                    >
                        {issuesQuery.isPending ? (
                            <p className="text-sm text-muted-foreground">Loading tasks…</p>
                        ) : recent.length === 0 ? (
                            <p className="text-sm text-muted-foreground">No tasks in this project yet.</p>
                        ) : (
                            <ul className="divide-y divide-border/60">
                                {recent.map((issue) => (
                                    <li key={issue.id} className="flex items-center gap-3 py-2">
                                        <span
                                            className="w-14 shrink-0 truncate font-mono text-xs text-muted-foreground">{issue.identifier ?? "—"}</span>
                                        <span className="min-w-0 flex-1 truncate text-sm">{issue.title}</span>
                                        <StatusBadge status={issue.status}/>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </OverviewSection>

                    <OverviewSection
                        title="Repositories & workspaces"
                        action={
                            <div className="flex flex-wrap items-center gap-2">
                            <AddProjectRepositoryButton project={project}/>
                            <Button size="sm" variant="ghost" onClick={() => onNavigateTab("configuration")}>
                                Manage <ArrowRight className="size-4"/>
                            </Button>
                            </div>
                        }
                    >
                        {workspaces.length === 0 ? (
                            <p className="text-sm text-muted-foreground">No repositories or workspaces linked yet.</p>
                        ) : (
                            <ul className="space-y-2">
                                {workspaces.map((workspace) => (
                                    <li key={workspace.id}
                                        className="flex items-start gap-2 rounded-md border border-border/60 px-3 py-2">
                                        <GitBranch className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
                                        <div className="min-w-0">
                                            <div className="truncate text-sm font-medium">{workspace.name}</div>
                                            <div className="truncate font-mono text-xs text-muted-foreground">
                                                {workspace.repoUrl ?? workspace.cwd ?? "—"}
                                            </div>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </OverviewSection>
                </div>

                <div className="space-y-4 lg:col-span-2">
                    <OverviewSection title="Details">
                        <dl className="space-y-2 text-sm">
                            <div className="flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Status</dt>
                                <dd><StatusBadge status={project.status} label={projectStatusLabel(project.status)}/></dd>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Visibility</dt>
                                <dd className="capitalize">{project.visibility === "private" ? "Private" : "Open to company"}</dd>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Key</dt>
                                <dd className="font-mono text-xs">{project.urlKey}</dd>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Decision owner</dt>
                                <dd className="truncate">{decisionOwner?.name ?? decisionOwner?.email ?? "Company default"}</dd>
                            </div>
                            {project.targetDate ? (
                                <div className="flex items-center justify-between gap-2">
                                    <dt className="text-muted-foreground">Target date</dt>
                                    <dd>{new Date(project.targetDate).toLocaleDateString()}</dd>
                                </div>
                            ) : null}
                        </dl>
                    </OverviewSection>

                    <OverviewSection
                        title="Team & access"
                        action={
                            <Button size="sm" variant="ghost" onClick={() => onNavigateTab("members")}>
                                Members <ArrowRight className="size-4"/>
                            </Button>
                        }
                    >
                        {membersQuery.isPending ? (
                            <p className="text-sm text-muted-foreground">Loading access…</p>
                        ) : members.length === 0 ? (
                            <p className="text-sm text-muted-foreground">
                                {project.visibility === "private" ? "No explicit access members yet." : "Open to the whole company."}
                            </p>
                        ) : (
                            <ul className="space-y-1.5">
                                {members.slice(0, 6).map((member) => (
                                    <li key={member.id} className="flex items-center justify-between gap-2 text-sm">
                                        <span
                                            className="min-w-0 truncate">{member.subjectDisplayName ?? "Unknown member"}</span>
                                        <span
                                            className="shrink-0 text-xs text-muted-foreground">{accessMemberRole(member, project)}</span>
                                    </li>
                                ))}
                                {members.length > 6 ? (
                                    <li className="text-xs text-muted-foreground">+{members.length - 6} more</li>
                                ) : null}
                            </ul>
                        )}
                    </OverviewSection>
                </div>
            </div>
        </div>
    );
}

/* ── Members & Access tab (new, real data) ── */

function ProjectMembersTab({project, companyId}: {project: Project; companyId: string}) {
    const {data: session} = useQuery({queryKey: queryKeys.auth.session, queryFn: () => authApi.getSession()});
    const {data: boardAccess} = useQuery({
        queryKey: queryKeys.access.currentBoardAccess,
        queryFn: () => accessApi.getCurrentBoardAccess(),
    });
    const canManage = canManageProjectPrivacy(
        project,
        session?.user?.id ?? session?.session?.userId ?? null,
        boardAccess,
    );
    const membersQuery = useQuery({
        queryKey: queryKeys.projects.accessMembers(project.id),
        queryFn: () => projectsApi.listAccessMembers(project.id, companyId),
        enabled: !!companyId,
    });
    const members = membersQuery.data ?? [];

    return (
        <div className="max-w-3xl space-y-4">
            <Card className="flex flex-col gap-4 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h3 className="text-sm font-semibold">Members & access</h3>
                        <p className="text-xs text-muted-foreground">
                            {project.visibility === "private"
                                ? "Access members can discover this project and read every task in it."
                                : "This project is open to the whole company. Add explicit members to keep context when it becomes private."}
                        </p>
                    </div>
                    <ProjectAccessMembers project={project} canManage={canManage}/>
                </div>

                {membersQuery.isPending ? (
                    <p className="text-sm text-muted-foreground">Loading access members…</p>
                ) : membersQuery.isError ? (
                    <p className="text-sm text-destructive">Couldn&apos;t load project access members.</p>
                ) : members.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No explicit access members yet.</p>
                ) : (
                    <ul className="divide-y divide-border/60">
                        {members.map((member) => (
                            <li key={member.id} className="flex items-center gap-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <div
                                        className="truncate text-sm font-medium">{member.subjectDisplayName ?? "Unknown member"}</div>
                                    <div className="text-xs text-muted-foreground">{accessMemberRole(member, project)}</div>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </Card>
        </div>
    );
}

/* ── Main project page ── */

export function ProjectDetail() {
    const {companyPrefix, projectId, filter} = useParams<{
        companyPrefix?: string;
        projectId: string;
        filter?: string;
    }>();
    const {companies, selectedCompanyId, setSelectedCompanyId} = useCompany();
    const workspace = useCoordinatorWorkspaceEnabled();
    const classicWorkspace = workspace.loaded && !workspace.enabled;
    const {closePanel} = usePanel();
    const {setBreadcrumbs} = useBreadcrumbs();
    const {pushToast} = useToastActions();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const location = useLocation();
    const [fieldSaveStates, setFieldSaveStates] = useState<Partial<Record<ProjectConfigFieldKey, ProjectFieldSaveState>>>({});
    const [dismissedLeftProjectIds, setDismissedLeftProjectIds] = useState<Set<string>>(() => new Set());
    const fieldSaveRequestIds = useRef<Partial<Record<ProjectConfigFieldKey, number>>>({});
    const fieldSaveTimers = useRef<Partial<Record<ProjectConfigFieldKey, ReturnType<typeof setTimeout>>>>({});
    const routeProjectRef = projectId ?? "";
    const routeCompanyId = useMemo(() => {
        if (!companyPrefix) return null;
        const requestedPrefix = companyPrefix.toUpperCase();
        return companies.find((company) => company.issuePrefix.toUpperCase() === requestedPrefix)?.id ?? null;
    }, [companies, companyPrefix]);
    const lookupCompanyId = routeCompanyId ?? selectedCompanyId ?? undefined;
    const canFetchProject = routeProjectRef.length > 0 && (isUuidLike(routeProjectRef) || Boolean(lookupCompanyId));
    const activeRouteTab = routeProjectRef ? resolveProjectTab(location.pathname, routeProjectRef) : null;
    const pluginTabFromSearch = useMemo(() => {
        const tab = new URLSearchParams(location.search).get("tab");
        return isProjectPluginTab(tab) ? tab : null;
    }, [location.search]);
    const activeTab = activeRouteTab ?? pluginTabFromSearch;

    const projectQuery = useQuery({
        queryKey: [...queryKeys.projects.detail(routeProjectRef), lookupCompanyId ?? null],
        queryFn: () => projectsApi.get(routeProjectRef, lookupCompanyId),
        enabled: canFetchProject,
        // Canonicalizing the same project's URL must not unmount its edit form
        // while the alias query loads. Never carry data into another company or project.
        placeholderData: (previous) => previous &&
        previous.companyId === lookupCompanyId &&
        (previous.id === routeProjectRef || projectRouteRef(previous) === routeProjectRef)
            ? previous
            : undefined,
    });
    const {data: project, isLoading, error} = projectQuery;
    const projectView = useQueryView(projectQuery);
    const canonicalProjectRef = project ? projectRouteRef(project) : routeProjectRef;
    const projectLookupRef = project?.id ?? routeProjectRef;
    const resolvedCompanyId = project?.companyId ?? selectedCompanyId;
    const membershipsQuery = useResourceMemberships(resolvedCompanyId);
    const membershipMutation = useResourceMembershipMutation(resolvedCompanyId);
    const projectMembershipState = project?.id
        ? resourceMembershipState(membershipsQuery.data, "project", project.id)
        : "joined";
    const experimentalSettingsQuery = useQuery({
        queryKey: queryKeys.instance.experimentalSettings,
        queryFn: () => instanceSettingsApi.getExperimental(),
    });
    const {
        slots: pluginDetailSlots,
        isLoading: pluginDetailSlotsLoading,
    } = usePluginSlots({
        slotTypes: ["detailTab"],
        entityType: "project",
        companyId: resolvedCompanyId,
        enabled: !!resolvedCompanyId,
    });
    const pluginTabItems = useMemo(
        () => pluginDetailSlots.map((slot) => ({
            value: `plugin:${slot.pluginKey}:${slot.id}` as ProjectPluginTab,
            label: slot.displayName,
            slot,
        })),
        [pluginDetailSlots],
    );
    const activePluginTab = pluginTabItems.find((item) => item.value === activeTab) ?? null;
    // The slots query is disabled until the project's company resolves, and a
    // disabled query reports isLoading=false — so "not loading" alone cannot
    // distinguish "contribution unavailable" from "not asked yet" on cold loads.
    const pluginTabDecisionLoaded = Boolean(resolvedCompanyId) && !pluginDetailSlotsLoading;
    const isolatedWorkspacesEnabled = experimentalSettingsQuery.data?.enableIsolatedWorkspaces === true;
    const workspaceTabProjectId = project?.id ?? null;
    const workspaceTabIssuesQuery = useQuery({
        queryKey: workspaceTabProjectId && resolvedCompanyId
            ? queryKeys.issues.listByProject(resolvedCompanyId, workspaceTabProjectId)
            : ["issues", "__workspace-tab__", "disabled"],
        queryFn: () => issuesApi.list(resolvedCompanyId!, {projectId: workspaceTabProjectId!}),
        enabled: Boolean(resolvedCompanyId && workspaceTabProjectId && isolatedWorkspacesEnabled),
    });
    const {data: workspaceTabIssues = [], isLoading: isWorkspaceTabIssuesLoading} = workspaceTabIssuesQuery;
    const workspaceTabIssuesView = useQueryView(workspaceTabIssuesQuery);
    const workspaceTabExecutionWorkspacesQuery = useQuery({
        queryKey: workspaceTabProjectId && resolvedCompanyId
            ? queryKeys.executionWorkspaces.list(resolvedCompanyId, {projectId: workspaceTabProjectId})
            : ["execution-workspaces", "__workspace-tab__", "disabled"],
        queryFn: () => executionWorkspacesApi.list(resolvedCompanyId!, {projectId: workspaceTabProjectId!}),
        enabled: Boolean(resolvedCompanyId && workspaceTabProjectId && isolatedWorkspacesEnabled),
    });
    const {
        data: workspaceTabExecutionWorkspaces = [],
        isLoading: isWorkspaceTabExecutionWorkspacesLoading,
    } = workspaceTabExecutionWorkspacesQuery;
    const workspaceTabExecutionWorkspacesView = useQueryView(workspaceTabExecutionWorkspacesQuery);
    const workspaceSummaries = useMemo(() => {
        if (!project || !isolatedWorkspacesEnabled) return [];
        return buildProjectWorkspaceSummaries({
            project,
            issues: workspaceTabIssues,
            executionWorkspaces: workspaceTabExecutionWorkspaces,
        });
    }, [project, isolatedWorkspacesEnabled, workspaceTabIssues, workspaceTabExecutionWorkspaces]);
    const showWorkspacesTab = isolatedWorkspacesEnabled && workspaceSummaries.length > 0;
    const workspaceTabReconnecting =
        workspaceTabIssuesView.kind === "reconnecting" || workspaceTabExecutionWorkspacesView.kind === "reconnecting";
    const workspaceTabDecisionLoaded =
        experimentalSettingsQuery.isFetched &&
        (!isolatedWorkspacesEnabled ||
            (!isWorkspaceTabIssuesLoading && !isWorkspaceTabExecutionWorkspacesLoading && !workspaceTabReconnecting));
    // Only a real failure shows an error; loaded summaries stay through an outage.
    const workspaceTabFailure = workspaceTabIssuesView.kind === "error"
        ? workspaceTabIssuesView
        : workspaceTabExecutionWorkspacesView.kind === "error"
            ? workspaceTabExecutionWorkspacesView
            : null;

    useEffect(() => {
        if (!project?.companyId || project.companyId === selectedCompanyId) return;
        setSelectedCompanyId(project.companyId, {source: "route_sync"});
    }, [project?.companyId, selectedCompanyId, setSelectedCompanyId]);

    const invalidateProject = () => {
        queryClient.invalidateQueries({queryKey: queryKeys.projects.detail(routeProjectRef)});
        queryClient.invalidateQueries({queryKey: queryKeys.projects.detail(projectLookupRef)});
        if (resolvedCompanyId) {
            queryClient.invalidateQueries({queryKey: queryKeys.projects.all(resolvedCompanyId)});
        }
    };

    const updateProject = useMutation({
        mutationFn: (data: Record<string, unknown>) =>
            projectsApi.update(projectLookupRef, data, resolvedCompanyId ?? lookupCompanyId),
        onSuccess: (updated, data) => {
            const notice = configurationWarningMessages(updated);
            if (notice) pushToast({title: "Project saved", body: notice, tone: "warn"});
            invalidateProject();
            if (data.visibility !== undefined) queryClient.invalidateQueries({queryKey: ["issues"]});
        },
    });

    const archiveProject = useMutation({
        mutationFn: (archived: boolean) =>
            projectsApi.update(
                projectLookupRef,
                {archivedAt: archived ? new Date().toISOString() : null},
                resolvedCompanyId ?? lookupCompanyId,
            ),
        onSuccess: (updatedProject, archived) => {
            invalidateProject();
            const name = updatedProject?.name ?? project?.name ?? "Project";
            if (archived) {
                pushToast({title: `"${name}" has been archived`, tone: "success"});
                navigate("/dashboard");
            } else {
                pushToast({title: `"${name}" has been unarchived`, tone: "success"});
            }
        },
        onError: (_, archived) => {
            pushToast({
                title: archived ? "Failed to archive project" : "Failed to unarchive project",
                tone: "error",
            });
        },
    });

    const uploadImage = useMutation({
        mutationFn: async (file: File) => {
            if (!resolvedCompanyId) throw new Error("No organization selected");
            return assetsApi.uploadImage(resolvedCompanyId, file, `projects/${projectLookupRef || "draft"}`);
        },
    });

    const {data: budgetOverview} = useQuery({
        queryKey: queryKeys.budgets.overview(resolvedCompanyId ?? "__none__"),
        queryFn: () => budgetsApi.overview(resolvedCompanyId!),
        enabled: !!resolvedCompanyId,
        refetchInterval: 30_000,
        staleTime: 5_000,
    });

    useEffect(() => {
        setBreadcrumbs([
            {label: "Projects", href: "/projects"},
            {label: project?.name ?? routeProjectRef ?? "Project"},
        ]);
    }, [setBreadcrumbs, project, routeProjectRef]);

    useEffect(() => {
        if (!project) return;
        if (routeProjectRef === canonicalProjectRef) return;
        if (isProjectPluginTab(activeTab)) {
            navigate(`/projects/${canonicalProjectRef}?tab=${encodeURIComponent(activeTab)}`, {replace: true});
            return;
        }
        if (activeTab === "overview") {
            navigate(`/projects/${canonicalProjectRef}/overview`, {replace: true});
            return;
        }
        if (activeTab === "members") {
            navigate(`/projects/${canonicalProjectRef}/members`, {replace: true});
            return;
        }
        if (activeTab === "configuration") {
            navigate(`/projects/${canonicalProjectRef}/configuration`, {replace: true});
            return;
        }
        if (activeTab === "budget") {
            navigate(`/projects/${canonicalProjectRef}/budget`, {replace: true});
            return;
        }
        if (activeTab === "plugin-operations") {
            navigate(`/projects/${canonicalProjectRef}/plugin-operations`, {replace: true});
            return;
        }
        if (activeTab === "workspaces") {
            navigate(`/projects/${canonicalProjectRef}/workspaces`, {replace: true});
            return;
        }
        if (activeTab === "list") {
            if (filter) {
                navigate(`/projects/${canonicalProjectRef}/issues/${filter}`, {replace: true});
                return;
            }
            navigate(`/projects/${canonicalProjectRef}/issues`, {replace: true});
            return;
        }
        navigate(`/projects/${canonicalProjectRef}`, {replace: true});
    }, [project, routeProjectRef, canonicalProjectRef, activeTab, filter, navigate, location.pathname]);

    useEffect(() => {
        closePanel();
        return () => closePanel();
    }, [closePanel]);

    useEffect(() => {
        if (!project?.id || projectMembershipState !== "joined") return;
        setDismissedLeftProjectIds((current) => {
            if (!current.has(project.id)) return current;
            const next = new Set(current);
            next.delete(project.id);
            return next;
        });
    }, [project?.id, projectMembershipState]);

    useEffect(() => {
        return () => {
            Object.values(fieldSaveTimers.current).forEach((timer) => {
                if (timer) clearTimeout(timer);
            });
        };
    }, []);

    const setFieldState = useCallback((field: ProjectConfigFieldKey, state: ProjectFieldSaveState) => {
        setFieldSaveStates((current) => ({...current, [field]: state}));
    }, []);

    const scheduleFieldReset = useCallback((field: ProjectConfigFieldKey, delayMs: number) => {
        const existing = fieldSaveTimers.current[field];
        if (existing) clearTimeout(existing);
        fieldSaveTimers.current[field] = setTimeout(() => {
            setFieldSaveStates((current) => {
                const next = {...current};
                delete next[field];
                return next;
            });
            delete fieldSaveTimers.current[field];
        }, delayMs);
    }, []);

    const updateProjectField = useCallback(async (field: ProjectConfigFieldKey, data: Record<string, unknown>) => {
        const requestId = (fieldSaveRequestIds.current[field] ?? 0) + 1;
        fieldSaveRequestIds.current[field] = requestId;
        setFieldState(field, "saving");
        try {
            const updated = await projectsApi.update(projectLookupRef, data, resolvedCompanyId ?? lookupCompanyId);
            const notice = configurationWarningMessages(updated);
            if (notice) pushToast({title: "Project saved", body: notice, tone: "warn"});
            invalidateProject();
            if (data.visibility !== undefined) queryClient.invalidateQueries({queryKey: ["issues"]});
            if (fieldSaveRequestIds.current[field] !== requestId) return;
            setFieldState(field, "saved");
            scheduleFieldReset(field, 1800);
        } catch (error) {
            if (fieldSaveRequestIds.current[field] !== requestId) return;
            setFieldState(field, "error");
            scheduleFieldReset(field, 3000);
            throw error;
        }
    }, [invalidateProject, lookupCompanyId, projectLookupRef, pushToast, queryClient, resolvedCompanyId, scheduleFieldReset, setFieldState]);

    const projectBudgetSummary = useMemo(() => {
        const matched = budgetOverview?.policies.find(
            (policy) => policy.scopeType === "project" && policy.scopeId === (project?.id ?? routeProjectRef),
        );
        if (matched) return matched;
        return {
            policyId: "",
            companyId: resolvedCompanyId ?? "",
            scopeType: "project",
            scopeId: project?.id ?? routeProjectRef,
            scopeName: project?.name ?? "Project",
            metric: "billed_cents",
            windowKind: "lifetime",
            amount: 0,
            unpricedEventCount: 0, pendingRunCount: 0,
            unpricedUsagePolicy: "block",
            observedAmount: 0,
            remainingAmount: 0,
            utilizationPercent: 0,
            warnPercent: 80,
            hardStopEnabled: true,
            notifyEnabled: true,
            isActive: false,
            status: "ok",
            paused: Boolean(project?.pausedAt),
            pauseReason: project?.pauseReason ?? null,
            windowStart: new Date(),
            windowEnd: new Date(),
        } satisfies BudgetPolicySummary;
    }, [budgetOverview?.policies, project, resolvedCompanyId, routeProjectRef]);

    const budgetMutation = useMutation({
        mutationFn: (amount: number) =>
            budgetsApi.upsertPolicy(resolvedCompanyId!, {
                scopeType: "project",
                scopeId: project?.id ?? routeProjectRef,
                amount,
                windowKind: "lifetime",
            }),
        onSuccess: () => {
            if (!resolvedCompanyId) return;
            queryClient.invalidateQueries({queryKey: queryKeys.budgets.overview(resolvedCompanyId)});
            queryClient.invalidateQueries({queryKey: queryKeys.projects.detail(routeProjectRef)});
            queryClient.invalidateQueries({queryKey: queryKeys.projects.detail(projectLookupRef)});
            queryClient.invalidateQueries({queryKey: queryKeys.projects.all(resolvedCompanyId)});
            queryClient.invalidateQueries({queryKey: queryKeys.dashboard(resolvedCompanyId)});
        },
    });

    if (pluginTabFromSearch && !activePluginTab && !error) {
        if (!pluginTabDecisionLoaded) {
            return <PageSkeleton variant="detail"/>;
        }
        return <Navigate to={`/projects/${canonicalProjectRef}/issues`} replace/>;
    }

    if (activeTab === "workspaces" && workspaceTabDecisionLoaded && !showWorkspacesTab) {
        return <Navigate to={`/projects/${canonicalProjectRef}/issues`} replace/>;
    }

    // Redirect bare /projects/:id to cached tab or default /issues
    if (routeProjectRef && activeTab === null) {
        let cachedTab: string | null = null;
        if (project?.id) {
            try {
                cachedTab = localStorage.getItem(`paperclip:project-tab:${project.id}`);
            } catch {
            }
        }
        if (cachedTab === "overview") {
            return <Navigate to={`/projects/${canonicalProjectRef}/overview`} replace/>;
        }
        if (cachedTab === "members") {
            return <Navigate to={`/projects/${canonicalProjectRef}/members`} replace/>;
        }
        if (cachedTab === "configuration") {
            return <Navigate to={`/projects/${canonicalProjectRef}/configuration`} replace/>;
        }
        if (cachedTab === "budget") {
            return <Navigate to={`/projects/${canonicalProjectRef}/budget`} replace/>;
        }
        if (cachedTab === "plugin-operations" && project?.managedByPlugin) {
            return <Navigate to={`/projects/${canonicalProjectRef}/plugin-operations`} replace/>;
        }
        if (cachedTab === "workspaces" && workspaceTabDecisionLoaded && showWorkspacesTab) {
            return <Navigate to={`/projects/${canonicalProjectRef}/workspaces`} replace/>;
        }
        if (cachedTab === "workspaces" && !workspaceTabDecisionLoaded) {
            return <PageSkeleton variant="detail"/>;
        }
        if (isProjectPluginTab(cachedTab)) {
            return <Navigate to={`/projects/${canonicalProjectRef}?tab=${encodeURIComponent(cachedTab)}`} replace/>;
        }
        return <Navigate to={`/projects/${canonicalProjectRef}/overview`} replace/>;
    }

    if (isLoading || projectView.kind === "reconnecting") return <PageSkeleton variant="detail"/>;
    if (projectView.kind === "error") {
        return <QueryErrorState size="page" error={error} action="load this project" onRetry={projectView.retry}
                                retrying={projectView.isFetching}/>;
    }
    if (!project) return null;
    const showLeftProjectNotice =
        classicWorkspace && projectMembershipState === "left" && !dismissedLeftProjectIds.has(project.id);
    const projectMembershipPending =
        membershipMutation.isPending &&
        membershipMutation.variables?.resourceType === "project" &&
        membershipMutation.variables.resourceId === project.id;
    const projectStarred = isStarred(membershipsQuery.data, "project", project.id);
    const projectStarPending = projectMembershipPending && membershipMutation.variables?.starred !== undefined;
    const projectJoinLeavePending = projectMembershipPending && membershipMutation.variables?.starred === undefined;

    const handleTabChange = (tab: ProjectTab) => {
        // Cache the active tab per project
        if (project?.id) {
            try {
                localStorage.setItem(`paperclip:project-tab:${project.id}`, tab);
            } catch {
            }
        }
        if (isProjectPluginTab(tab)) {
            navigate(`/projects/${canonicalProjectRef}?tab=${encodeURIComponent(tab)}`);
            return;
        }
        if (tab === "overview") {
            navigate(`/projects/${canonicalProjectRef}/overview`);
        } else if (tab === "members") {
            navigate(`/projects/${canonicalProjectRef}/members`);
        } else if (tab === "workspaces") {
            navigate(`/projects/${canonicalProjectRef}/workspaces`);
        } else if (tab === "budget") {
            navigate(`/projects/${canonicalProjectRef}/budget`);
        } else if (tab === "plugin-operations") {
            navigate(`/projects/${canonicalProjectRef}/plugin-operations`);
        } else if (tab === "configuration") {
            navigate(`/projects/${canonicalProjectRef}/configuration`);
        } else {
            navigate(`/projects/${canonicalProjectRef}/issues`);
        }
    };

    return (
        <div className="space-y-6">
            <Button variant="outline" size="sm" asChild>
                <Link to="/projects">
                    <ArrowLeft aria-hidden="true"/>
                    Back to projects
                </Link>
            </Button>
            {showLeftProjectNotice ? (
                <div
                    className="flex flex-wrap items-center gap-3 border border-yellow-300/35 bg-yellow-300/10 px-3 py-2 text-sm text-yellow-900 dark:text-yellow-100">
                    <p className="min-w-0 flex-1">
                        You left this project. It no longer appears in your sidebar.
                    </p>
                    <MembershipAction
                        compact
                        state="left"
                        pending={projectJoinLeavePending}
                        pendingState={projectJoinLeavePending ? membershipMutation.variables?.state : null}
                        resourceName={project.name}
                        onJoin={() => membershipMutation.mutate({
                            resourceType: "project",
                            resourceId: project.id,
                            resourceName: project.name,
                            state: "joined",
                        })}
                        onLeave={() => membershipMutation.mutate({
                            resourceType: "project",
                            resourceId: project.id,
                            resourceName: project.name,
                            state: "left",
                        })}
                    />
                    <button
                        type="button"
                        className="h-6 w-6 shrink-0 text-yellow-900/70 hover:text-yellow-900 dark:text-yellow-100/70 dark:hover:text-yellow-100"
                        aria-label="Dismiss project membership notice"
                        onClick={() => setDismissedLeftProjectIds((current) => new Set(current).add(project.id))}
                    >
                        ×
                    </button>
                </div>
            ) : null}
            <div className="flex items-start gap-3">
                <div className="h-7 flex items-center">
                    <ProjectTilePicker
                        color={project.color ?? null}
                        icon={project.icon ?? null}
                        onSelectIcon={(icon) => updateProject.mutate({icon})}
                        onSelectColor={(color) => updateProject.mutate({color})}
                    />
                </div>
                <div className="min-w-0 space-y-2">
                    <InlineEditor
                        value={project.name}
                        onSave={(name) => updateProject.mutate({name})}
                        as="h2"
                        className="text-xl font-bold"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{project.urlKey}</span>
                        <StatusBadge status={project.status} label={projectStatusLabel(project.status)}/>
                    </div>
                    {project.pauseReason === "budget" ? (
                        <div
                            className="inline-flex items-center gap-2 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 text-(length:--text-micro) font-medium uppercase tracking-(--tracking-caps) text-red-800 dark:text-red-200">
                            <span className="h-2 w-2 rounded-full bg-red-400"/>
                            Paused by budget hard stop
                        </div>
                    ) : null}
                    {project.managedByPlugin ? (
                        <div
                            className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-(length:--text-micro) font-medium text-muted-foreground">
                            <span className="h-2 w-2 rounded-full"
                                  style={{backgroundColor: project.color ?? "var(--project-seed)"}}/>
                            Managed by {project.managedByPlugin.pluginDisplayName}
                        </div>
                    ) : null}
                </div>
                {classicWorkspace && (
                    <div className="ml-auto flex items-center gap-2">
                        <StarToggle
                            size="button"
                            starred={projectStarred}
                            pending={projectStarPending}
                            resourceName={project.name}
                            onToggle={(next) => membershipMutation.mutate({
                                resourceType: "project",
                                resourceId: project.id,
                                resourceName: project.name,
                                starred: next,
                            })}
                        />
                    </div>
                )}
            </div>

            <SummarySlotCard
                companyId={resolvedCompanyId}
                scopeKind="project"
                scopeId={project.id}
                title="Project summary"
                description="Summarizer keeps the latest project status, next step, and operator-needed items here."
            />

            <PluginSlotOutlet
                slotTypes={["toolbarButton", "contextMenuItem"]}
                entityType="project"
                context={{
                    companyId: resolvedCompanyId ?? null,
                    companyPrefix: companyPrefix ?? null,
                    projectId: project.id,
                    projectRef: canonicalProjectRef,
                    entityId: project.id,
                    entityType: "project",
                }}
                className="flex flex-wrap gap-2"
                itemClassName="inline-flex"
                missingBehavior="placeholder"
            />

            <PluginLauncherOutlet
                placementZones={["toolbarButton"]}
                entityType="project"
                context={{
                    companyId: resolvedCompanyId ?? null,
                    companyPrefix: companyPrefix ?? null,
                    projectId: project.id,
                    projectRef: canonicalProjectRef,
                    entityId: project.id,
                    entityType: "project",
                }}
                className="flex flex-wrap gap-2"
                itemClassName="inline-flex"
            />

            <Tabs value={activeTab ?? "overview"} onValueChange={(value) => handleTabChange(value as ProjectTab)}>
                <PageTabBar
                    items={[
                        {value: "overview", label: "Overview"},
                        {value: "list", label: "Tasks"},
                        {value: "members", label: "Members & Access"},

                        ...(project.managedByPlugin ? [{value: "plugin-operations", label: "Plugin operations"}] : []),
                        ...(showWorkspacesTab ? [{value: "workspaces", label: "Workspaces"}] : []),
                        {value: "configuration", label: "Configuration"},
                        {value: "budget", label: "Budget"},
                        ...pluginTabItems.map((item) => ({
                            value: item.value,
                            label: item.label,
                        })),
                    ]}
                    align="start"
                    value={activeTab ?? "overview"}
                    onValueChange={(value) => handleTabChange(value as ProjectTab)}
                />
            </Tabs>


            {activeTab === "overview" && project?.id && resolvedCompanyId && (
                <ProjectOverviewTab
                    project={project}
                    companyId={resolvedCompanyId}
                    onNavigateTab={handleTabChange}
                    budget={projectBudgetSummary}
                />
            )}

            {activeTab === "members" && project?.id && resolvedCompanyId && (
                <ProjectMembersTab project={project} companyId={resolvedCompanyId}/>
            )}

            {activeTab === "list" && project?.id && resolvedCompanyId && (
                <ProjectIssuesList projectId={project.id} companyId={resolvedCompanyId}/>
            )}

            {activeTab === "plugin-operations" && project?.id && resolvedCompanyId && project.managedByPlugin && (
                <ProjectPluginOperationsList
                    projectId={project.id}
                    companyId={resolvedCompanyId}
                    pluginKey={project.managedByPlugin.pluginKey}
                />
            )}

            {activeTab === "workspaces" ? (
                workspaceTabDecisionLoaded ? (
                    workspaceTabFailure ? (
                        <QueryErrorState
                            error={workspaceTabFailure.error}
                            action="load workspaces"
                            onRetry={workspaceTabFailure.retry}
                            retrying={workspaceTabFailure.isFetching}
                        />
                    ) : (
                        <ProjectWorkspacesContent
                            companyId={resolvedCompanyId!}
                            projectId={project.id}
                            projectRef={canonicalProjectRef}
                            summaries={workspaceSummaries}
                        />
                    )
                ) : (
                    <p className="text-sm text-muted-foreground">Loading workspaces...</p>
                )
            ) : null}

            {activeTab === "configuration" && (
                <div className="max-w-4xl">
                    <ProjectProperties
                        project={project}
                        onUpdate={(data) => updateProject.mutate(data)}
                        onFieldUpdate={updateProjectField}
                        getFieldSaveState={(field) => fieldSaveStates[field] ?? "idle"}
                        onArchive={(archived) => archiveProject.mutate(archived)}
                        archivePending={archiveProject.isPending}
                    />
                </div>
            )}

            {activeTab === "budget" && resolvedCompanyId ? (
                <div className="max-w-3xl">
                    <BudgetPolicyCard
                        summary={projectBudgetSummary}
                        variant="plain"
                        isSaving={budgetMutation.isPending}
                        onSave={(amount) => budgetMutation.mutate(amount)}
                    />
                </div>
            ) : null}

            {activePluginTab && (
                <PluginSlotMount
                    slot={activePluginTab.slot}
                    context={{
                        companyId: resolvedCompanyId,
                        companyPrefix: companyPrefix ?? null,
                        projectId: project.id,
                        projectRef: canonicalProjectRef,
                        entityId: project.id,
                        entityType: "project",
                    }}
                    missingBehavior="placeholder"
                />
            )}
        </div>
    );
}
