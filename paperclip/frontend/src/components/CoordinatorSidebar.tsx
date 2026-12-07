import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Inbox, BookOpen, Boxes, Compass, Folder, History, LayoutDashboard, ListChecks, MessageCircle, Network, PanelLeftClose, PanelLeftOpen, Repeat, Search, Settings, Unplug, Workflow, type LucideIcon } from "lucide-react";
import type { Agent, DeploymentMode, IssueSummary, Project } from "@paperclipai/shared";
import { useCoordinatorAttentionCount } from "@/hooks/useCoordinatorAttentionCount";
import { instanceSettingsApi } from "@/api/instanceSettings";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useResponsibilitiesEnabled } from "@/hooks/useResponsibilitiesEnabled";
import { useSidebar } from "@/context/SidebarContext";
import { useRecentTasks } from "@/hooks/useRecentTasks";
import { useRecentTaskOpenWarmup } from "@/hooks/useRecentTaskOpenWarmup";
import { projectPinKey, usePinnedNavigation } from "@/hooks/usePinnedNavigation";
import { queryKeys } from "@/lib/queryKeys";
import type { RecentTaskEntry } from "@/lib/recent-tasks";
import { useLocation } from "@/lib/router";
import { agentRouteRef, projectRouteRef } from "@/lib/utils";
import { SidebarCompanyMenu } from "./SidebarCompanyMenu";
import { SidebarNavItem } from "./SidebarNavItem";
import { RecentTaskNavItem, recentTaskPathRef } from "./RecentTaskNavItem";
import { SidebarSection } from "./SidebarSection";
import { TruncatedTextMarqueeProvider } from "./TruncatedText";
import { useScrollbarWhileScrolling } from "./side-panel/use-scrollbar-while-scrolling";
import { FlyoutAppearanceProvider } from "./ui/flyout";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { StatusIcon } from "./StatusIcon";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { AgentAvatar } from "./AgentAvatar";
import { agentChatPinKey } from "./AgentChatPin";
import { PinnedNavigationList, type PinnedNavigationItem } from "./PinnedNavigationList";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { NavigationPinButton, type PinControls } from "./NavigationPinButton";
import { SidebarProjectTasks } from "./SidebarProjectTasks";
import { SidebarAccountMenu } from "./SidebarAccountMenu";

const NO_RECENT_TASKS: never[] = [];
const TASK_PIN_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const taskPinKey = (companyId: string, id: string) => `task:${companyId}:${id}`;

const workspaceDestinations = [
  // Agent Tasks is the single task concept (the legacy /issues board is retired from nav).
  { label: "Tasks", to: "/agent-tasks", icon: ListChecks },
  { label: "Projects", to: "/projects", icon: Folder },
  { label: "Routines", to: "/routines", icon: Repeat },
  { label: "Workflows", to: "/workflows", icon: Workflow },
  { label: "Artifacts", to: "/artifacts", icon: Boxes },
  { label: "Knowledge", to: "/knowledge", icon: BookOpen },
  { label: "Agents", to: "/agents/all", icon: Network },
  { label: "Skills", to: "/skills", icon: Boxes },
  { label: "Plugins", to: "/apps", icon: Unplug },
  { label: "Audit", to: "/activity", icon: History },
  { label: "Settings", to: "/settings", icon: Settings },
] as const;

/** Persistent desktop destinations when the full sidebar is collapsed. */
export function SidebarIconRail({ deploymentMode }: { deploymentMode?: DeploymentMode }) {
  const { toggleSidebar } = useSidebar();
  const { companyId, chats } = useAgentChatNavigation();
  const { enabled: responsibilitiesHome } = useResponsibilitiesEnabled();
  const attentionCount = useCoordinatorAttentionCount(companyId);
  const unreadChats = chats.data?.filter(chat => chat.isUnreadForMe).length ?? 0;
  const location = useLocation();
  const { data: experimental } = useQuery({
    queryKey: queryKeys.instance.experimentalSettings,
    queryFn: () => instanceSettingsApi.getExperimental(),
  });
  const groups = [
    [
      { label: "Dashboard", to: responsibilitiesHome ? "/responsibilities" : "/dashboard", icon: responsibilitiesHome ? Compass : LayoutDashboard, count: 0 },
      { label: "Inbox", to: "/decisions", icon: Inbox, count: attentionCount },
      { label: "Chat", to: "/chats", icon: MessageCircle, count: unreadChats },
      { label: "Search", to: "/search", icon: Search, count: 0 },
    ],
    [
      ...workspaceDestinations.filter(item => ["/agent-tasks", "/projects", "/routines", "/workflows", "/artifacts", "/knowledge"].includes(item.to)),
      ...(experimental?.enableCases ? [{ label: "Cases", to: "/cases", icon: Boxes }] : []),
    ],
    workspaceDestinations.filter(item => ["/agents/all", "/skills", "/apps"].includes(item.to)),
    workspaceDestinations.filter(item => ["/activity", "/settings"].includes(item.to)),
  ];
  return <aside className="flex h-full w-full flex-col border-r border-border bg-sidebar" aria-label="Collapsed sidebar">
    <div className="flex h-(--design-page-header-height) shrink-0 items-center justify-center">
      <Tooltip><TooltipTrigger asChild><Button autoFocus variant="ghost" size="icon" onClick={toggleSidebar} aria-label="Expand sidebar" aria-expanded={false}><PanelLeftOpen aria-hidden /></Button></TooltipTrigger><TooltipContent side="right">Expand sidebar</TooltipContent></Tooltip>
    </div>
    <nav aria-label="Workspace navigation" className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto py-2">
      {groups.map((items, index) => <div key={index} className="flex w-full shrink-0 flex-col items-center gap-0.5">
        {index > 0 && <div role="separator" className="my-1 w-6 border-t border-border" />}
        {items.map(item => {
          const count = "count" in item ? item.count : 0;
          const label = count > 0 ? `${item.label} · ${count} ${item.to === "/decisions" ? "decisions" : "unread chats"}` : item.label;
          return <Tooltip key={item.to}><TooltipTrigger asChild>
            <div><SidebarNavItem to={item.to} label={label} icon={item.icon} alert={count > 0} labelClassName="sr-only" className="mx-0 size-10 shrink-0 justify-center p-0" active={item.to === "/agents/all" ? /\/agents(?:\/|$)/.test(location.pathname) : undefined} /></div>
          </TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>;
        })}
      </div>)}
    </nav>
    <SidebarAccountMenu compact deploymentMode={deploymentMode} />
  </aside>;
}

export function buildPinnedNavigationItems(
  pins: readonly string[],
  agents: readonly Agent[],
  destinations: readonly { to: string; label: string; icon: LucideIcon }[],
  tasks: readonly IssueSummary[] = [],
  projects: readonly Project[] = [],
): PinnedNavigationItem[] {
  if (!pins.length) return [];
  const keys = new Set(pins);
  const items = new Map<string, PinnedNavigationItem>(destinations.map(item => [item.to, { key: item.to, to: item.to, label: item.label, icon: <item.icon className="size-4" /> }]));
  for (const agent of agents) {
    const key = agentChatPinKey(agent.companyId, agent.id);
    if (keys.has(key)) items.set(key, { key, to: `/chats/${encodeURIComponent(agentRouteRef(agent))}`, label: agent.name, icon: <AgentAvatar agent={agent} size={16} /> });
  }
  for (const task of tasks) {
    const key = taskPinKey(task.companyId, task.id);
    if (keys.has(key)) items.set(key, { key, to: `/issues/${recentTaskPathRef(task)}`, label: task.title, icon: <StatusIcon {...taskStatusIconProps(task)} />, task });
  }
  for (const project of projects) {
    const key = projectPinKey(project);
    if (keys.has(key)) items.set(key, { key, label: project.name, project });
  }
  return pins.flatMap(key => {
    const item = items.get(key);
    return item ? [item] : [];
  });
}

type RecentTaskLink = Omit<RecentTaskEntry, "recordedAt">;

function RecentPinRow({ pinKey, label, pins, children }: { pinKey: string; label: string; pins: PinControls; children: ReactNode }) {
  if (!pins.canPin) return <>{children}</>;
  return <div className="design-sidebar-pin-target relative min-w-0">
    {children}
    <NavigationPinButton pinKey={pinKey} label={label} pins={pins} className="absolute right-3 top-1/2 size-7 -translate-y-1/2" />
  </div>;
}

function RecentTaskPinRow({ task, pins }: { task: RecentTaskLink; pins: PinControls }) {
  return <RecentPinRow pinKey={taskPinKey(task.companyId, task.id)} label={task.title} pins={pins}>
    <RecentTaskNavItem className="design-sidebar-item" task={task} label={task.title} iconNode={<StatusIcon {...taskStatusIconProps(task)} />} />
  </RecentPinRow>;
}

function RecentNavigationList({ children }: { children: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const handleScroll = useScrollbarWhileScrolling();
  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const measure = () => {
      viewport.dataset.overflowTop = String(viewport.scrollTop > 1);
      viewport.dataset.overflowBottom = String(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1);
    };
    measure();
    viewport.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(viewport);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => { viewport.removeEventListener("scroll", measure); observer?.disconnect(); };
  }, []);
  return <div ref={scrollRef} className="design-sidebar-recent-list max-h-64 scrollbar-while-scrolling" onScroll={handleScroll} role="region" aria-label="Recents" tabIndex={0}>
    <div ref={contentRef} className="design-sidebar-recent-content">{children}</div>
  </div>;
}

/** The navigation is a view of the existing records; it never creates a chat
 * or task just because someone visits or switches agents. */
export function CoordinatorSidebar({ children }: { children?: ReactNode }) {
  const { sidebarOpen, toggleSidebar } = useSidebar();
  const { companyId, userId, agents, chats, session } = useAgentChatNavigation();
  const unreadChatCount = chats.data?.filter(chat => chat.isUnreadForMe).length ?? 0;
  const pinnedNavigation = usePinnedNavigation(userId);
  const pinnedTaskIds = useMemo(() => {
    if (!companyId || !session.isSuccess) return [];
    const prefix = taskPinKey(companyId, "");
    return pinnedNavigation.pins.flatMap(key => {
      if (!key.startsWith(prefix)) return [];
      const id = key.slice(prefix.length);
      return TASK_PIN_ID_PATTERN.test(id) ? [id] : [];
    });
  }, [companyId, pinnedNavigation.pins, session.isSuccess]);
  const { data: experimental } = useQuery({
    queryKey: queryKeys.instance.experimentalSettings,
    queryFn: () => instanceSettingsApi.getExperimental(),
  });
  // The home flag selects one Dashboard destination; all pages stay visible.
  const { enabled: responsibilitiesHome } = useResponsibilitiesEnabled();
  const [recentsOpen, setRecentsOpen] = useState(true);
  const { entries: recentTasks, pinnedTasks } = useRecentTasks({ companyId, userId, pinnedTaskIds });
  // Warm opens only while the Recents list is on screen.
  const location = useLocation();
  useRecentTaskOpenWarmup({ companyId, userId, tasks: session.isSuccess ? recentTasks : NO_RECENT_TASKS, navigationKey: location.pathname });
  const attentionCount = useCoordinatorAttentionCount(companyId);
  const { data: projects } = useQuery({ ...companyProjectsQuery(companyId!), enabled: !!companyId });
  // Fixed destinations already appear in the sidebar. Keep saved route pins
  // intact, but show only record shortcuts here so navigation never repeats.
  const orderedPins = useMemo(() => buildPinnedNavigationItems(pinnedNavigation.pins, agents.data ?? [], [],
    pinnedTasks, session.isSuccess ? projects : undefined), [pinnedNavigation.pins, agents.data, pinnedTasks, projects, session.isSuccess]);
  // Only project IDs and visit times are kept in memory. Labels and task lists
  // always come from the authorized API, scoped to the current person/company.
  const scope = `${companyId}:${userId}`;
  const [projectVisits, setProjectVisits] = useState<{ scope: string; entries: Record<string, number> }>({ scope, entries: {} });
  useEffect(() => {
    const ref = location.pathname.match(/\/projects\/([^/]+)/)?.[1];
    const project = projects?.find(item => item.id === ref || projectRouteRef(item) === ref);
    if (!project) return;
    setProjectVisits(previous => ({ scope, entries: { ...(previous.scope === scope ? previous.entries : {}), [project.id]: Date.now() } }));
  }, [location.pathname, projects, scope]);
  const recents = useMemo(() => {
    const roster = new Map((agents.data ?? []).map(agent => [agent.id, agent]));
    const taskRows = recentTasks.map(task => ({ kind: "task" as const, id: task.id, time: task.recordedAt, task }));
    const chatRows = (chats.data ?? []).flatMap(chat => {
      const agent = chat.conversationAgentId ? roster.get(chat.conversationAgentId) : null;
      return agent ? [{ kind: "chat" as const, id: chat.id, time: new Date(chat.updatedAt).getTime(), agent }] : [];
    });
    const projectRows = (projects ?? []).flatMap(project => projectVisits.scope === scope && projectVisits.entries[project.id]
      ? [{ kind: "project" as const, id: project.id, time: projectVisits.entries[project.id]!, project }] : []);
    return [...taskRows, ...chatRows, ...projectRows].sort((a, b) => b.time - a.time);
  }, [agents.data, chats.data, recentTasks, projects, projectVisits, scope]);
  return <FlyoutAppearanceProvider><TruncatedTextMarqueeProvider><aside className="coordinator-sidebar design-sidebar w-full">
    <div className="design-sidebar-brand">
      <SidebarCompanyMenu compact />
      <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" className="design-sidebar-search" aria-label="Collapse sidebar" aria-expanded={sidebarOpen} onClick={toggleSidebar}><PanelLeftClose aria-hidden /></Button></TooltipTrigger><TooltipContent side="right">Collapse sidebar</TooltipContent></Tooltip>
    </div>
    <nav className="design-sidebar-navigation" aria-label="Workspace navigation">
      <div className="design-sidebar-primary">
        <div className="design-sidebar-primary">
          <SidebarNavItem className="design-sidebar-item" to={responsibilitiesHome ? "/responsibilities" : "/dashboard"} label="Dashboard" icon={responsibilitiesHome ? Compass : LayoutDashboard} />
          <SidebarNavItem className="design-sidebar-item" to="/decisions" label="Inbox" icon={Inbox} badge={attentionCount} badgeLabel="decisions" />
          <SidebarNavItem className="design-sidebar-item" to="/chats" label="Chat" icon={MessageCircle} badge={unreadChatCount} badgeLabel="unread chats" />
          <SidebarNavItem className="design-sidebar-item" to="/search" label="Search" icon={Search} trailing={<kbd className="ml-auto rounded border border-border px-1.5 font-sans text-xs text-muted-foreground" title="Search current page or quick search">/</kbd>} />
        </div>
      </div>
      <SidebarSection label="Workspace">
        {workspaceDestinations.filter(item => ["/agent-tasks", "/projects", "/routines", "/workflows", "/artifacts", "/knowledge"].includes(item.to)).map(item =>
          <SidebarNavItem key={item.to} className="design-sidebar-item" {...item} />)}
        {experimental?.enableCases && <SidebarNavItem className="design-sidebar-item" to="/cases" label="Cases" icon={Boxes} />}
      </SidebarSection>
      <SidebarSection label="Organization">
        {workspaceDestinations.filter(item => ["/agents/all", "/skills", "/apps"].includes(item.to)).map(item =>
          <SidebarNavItem key={item.to} className="design-sidebar-item" {...item} active={item.to === "/agents/all" ? /\/agents(?:\/|$)/.test(location.pathname) : undefined} />)}
      </SidebarSection>
      <SidebarSection label="Administration">
        {workspaceDestinations.filter(item => ["/activity", "/settings"].includes(item.to)).map(item =>
          <SidebarNavItem key={item.to} className="design-sidebar-item" {...item} />)}
      </SidebarSection>
      {orderedPins.length > 0 && <SidebarSection label="Pinned">
        <PinnedNavigationList key={`${companyId}:${userId}`} items={orderedPins} userId={userId} onReorder={pinnedNavigation.reorder} onUnpin={pinnedNavigation.toggle} />
      </SidebarSection>}
      {pinnedNavigation.error && <p role="alert" className="px-4 py-2 text-xs text-destructive">{pinnedNavigation.error}</p>}
      {session.isSuccess && recents.length > 0 && <div className="shrink-0"><SidebarSection label="Recents" collapsible={{ open: recentsOpen, onOpenChange: setRecentsOpen }}>
        <RecentNavigationList>
        {recents.map(item => item.kind === "task"
          ? <RecentTaskPinRow key={`${scope}:${item.id}`} task={item.task} pins={pinnedNavigation} />
          : item.kind === "chat"
            ? <RecentPinRow key={item.id} pinKey={agentChatPinKey(item.agent.companyId, item.agent.id)} label={item.agent.name} pins={pinnedNavigation}>
                <SidebarNavItem className="design-sidebar-item" to={`/chats/${encodeURIComponent(agentRouteRef(item.agent))}`} label={item.agent.name} iconNode={<AgentAvatar agent={item.agent} size={16} />} />
              </RecentPinRow>
            : <SidebarProjectTasks key={`${scope}:${item.id}`} project={item.project} userId={userId}
                renderTask={task => <RecentTaskPinRow task={task} pins={pinnedNavigation} />}
                renderRow={toggle => <RecentPinRow pinKey={projectPinKey(item.project)} label={item.project.name} pins={pinnedNavigation}>
                  {toggle}
                </RecentPinRow>} />)}
        </RecentNavigationList>
      </SidebarSection></div>}
      {children}
    </nav>
  </aside></TruncatedTextMarqueeProvider></FlyoutAppearanceProvider>;
}

