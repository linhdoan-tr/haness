import { projectWorkspaceHubConfigSchema, type WorkspaceResource } from "@paperclipai/shared";
import { WorkspaceResourceEditor } from "./WorkspaceResourceEditor";
import { WorkspaceGovernancePanel } from "./WorkspaceGovernancePanel";
import {useEffect, useMemo, useState} from "react";
import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {History, Plus, Save, Send} from "lucide-react";
import type {Project, ProjectWorkspaceProfileConfig} from "@paperclipai/shared";
import {projectsApi} from "../api/projects";
import {describeError} from "../api/errors";
import {useToastActions} from "../context/ToastContext";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";

const PROFILE_QUERY_KEY = (projectId: string) => ["projectWorkspaceProfiles", projectId] as const;

const EMPTY_CONFIG: ProjectWorkspaceProfileConfig = {
  name: "",
  taskType: "development",
  description: null,
  repositoryWorkspaceIds: [],
  contextInstructions: "",
  hub: projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1"}),
};

function profileKeyForName(name: string) {
  return name.trim().toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "profile";
}

function sameConfig(left: ProjectWorkspaceProfileConfig | null, right: ProjectWorkspaceProfileConfig | null) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function ProjectWorkspaceProfiles({project, section = "resources"}: {project: Project; section?: string}) {
  const queryClient = useQueryClient();
  const {pushToast} = useToastActions();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [form, setForm] = useState<ProjectWorkspaceProfileConfig>(EMPTY_CONFIG);
  const [baselineConfig, setBaselineConfig] = useState<ProjectWorkspaceProfileConfig | null>(null);
  const [expectedRevision, setExpectedRevision] = useState(1);

  const profilesQuery = useQuery({
    queryKey: PROFILE_QUERY_KEY(project.id),
    queryFn: () => projectsApi.listWorkspaceProfiles(project.id, project.companyId),
  });
  const workspacesQuery = useQuery({
    queryKey: ["projectWorkspaces", project.id],
    queryFn: () => projectsApi.listWorkspaces(project.id, project.companyId),
  });
  const profiles = profilesQuery.data ?? [];
  const workspaces = workspacesQuery.data ?? [];
  const selected = profiles.find(profile => profile.id === selectedId) ?? null;
  const isDirty = creating || !sameConfig(form, baselineConfig);

  useEffect(() => {
    setSelectedId(null);
    setCreating(false);
    setForm(EMPTY_CONFIG);
    setBaselineConfig(null);
  }, [project.id]);

  useEffect(() => {
    if (selectedId || creating || !profiles.length) return;
    const profile = profiles.find(item => item.isPrimary) ?? profiles[0];
    const config = profile.draftConfig ?? profile.publishedConfig ?? EMPTY_CONFIG;
    setSelectedId(profile.id); setForm(config); setBaselineConfig(config); setExpectedRevision(profile.draftRevision);
  }, [profiles, selectedId, creating]);

  const refreshProfiles = () => queryClient.invalidateQueries({queryKey: PROFILE_QUERY_KEY(project.id)});
  async function refreshSelected() {
    const result = await profilesQuery.refetch();
    const profile = result.data?.find(item => item.id === selectedId);
    if (profile) {
      const config = profile.draftConfig ?? profile.publishedConfig ?? EMPTY_CONFIG;
      setForm(config); setBaselineConfig(config); setExpectedRevision(profile.draftRevision);
    }
  }
  const hub = form.hub ?? projectWorkspaceHubConfigSchema.parse({schemaVersion: "hub.workspace/v1"});
  const resourceKinds: Record<string, WorkspaceResource["kind"]> = {repositories:"repository", components:"component", sources:"source", context:"instruction", environments:"environment", skills:"skill", quality:"quality", policies:"policy", planning:"specification"};


  const createProfile = useMutation({
    mutationFn: () => projectsApi.createWorkspaceProfile(project.id, {
      profileKey: profileKeyForName(form.name),
      isPrimary: profiles.length === 0,
      config: form,
    }, project.companyId),
    onSuccess: async profile => {
      await refreshProfiles();
      setCreating(false);
      setSelectedId(profile.id);
      setForm(profile.draftConfig ?? EMPTY_CONFIG);
      setBaselineConfig(profile.draftConfig);
      setExpectedRevision(profile.draftRevision);
      pushToast({title: "Profile draft created", body: "Review the configuration, then publish a version.", tone: "success"});
    },
    onError: error => pushToast({title: "Could not create profile", body: describeError(error, {action: "create the profile"}).body, tone: "error"}),
  });

  const saveDraft = useMutation({
    mutationFn: () => {
      if (!selected) throw new Error("Select a workspace profile first");
      return projectsApi.updateWorkspaceProfileDraft(
        project.id,
        selected.id,
        expectedRevision,
        form,
        project.companyId,
      );
    },
    onSuccess: async profile => {
      setForm(profile.draftConfig ?? EMPTY_CONFIG);
      setBaselineConfig(profile.draftConfig);
      setExpectedRevision(profile.draftRevision);
      await refreshProfiles();
      pushToast({title: "Draft saved", body: "The published profile is unchanged until you publish this draft.", tone: "success"});
    },
    onError: error => { void profilesQuery.refetch(); pushToast({title: "Could not save draft", body: describeError(error, {action: "save the profile draft"}).body, tone: "error"}); },
  });

  const publish = useMutation({
    mutationFn: () => {
      if (!selected?.draftConfig) throw new Error("Save a draft before publishing");
      return projectsApi.publishWorkspaceProfile(project.id, selected.id, expectedRevision, null, project.companyId);
    },
    onSuccess: async version => {
      setBaselineConfig(version.config);
      setForm(version.config);
      setExpectedRevision(revision => revision + 1);
      await refreshProfiles();
      setShowHistory(false);
      pushToast({title: `Published version ${version.version}`, body: "New work can now select this profile version.", tone: "success"});
    },
    onError: error => pushToast({title: "Could not publish profile", body: describeError(error, {action: "publish the profile"}).body, tone: "error"}),
  });

  const versionsQuery = useQuery({
    queryKey: [...PROFILE_QUERY_KEY(project.id), selectedId, "versions"],
    queryFn: () => projectsApi.listWorkspaceProfileVersions(project.id, selectedId!, project.companyId),
    enabled: Boolean(selectedId && (showHistory || section === "history")),
  });
  const versions = useMemo(() => versionsQuery.data ?? [], [versionsQuery.data]);
  const busy = createProfile.isPending || saveDraft.isPending || publish.isPending;
  const stale = !!selected && selected.draftRevision !== expectedRevision;

  function startCreate() {
    setSelectedId(null);
    setShowHistory(false);
    setForm(EMPTY_CONFIG);
    setCreating(true);
  }

  function selectProfile(id: string) {
    const profile = profiles.find(candidate => candidate.id === id);
    if (!profile) return;
    const config = profile.draftConfig ?? profile.publishedConfig ?? EMPTY_CONFIG;
    setForm(config);
    setBaselineConfig(config);
    setExpectedRevision(profile.draftRevision);
    setCreating(false);
    setShowHistory(false);
    setSelectedId(id);
  }

  function updateForm(patch: Partial<ProjectWorkspaceProfileConfig>) {
    setForm(current => ({...current, ...patch}));
  }

  if (profilesQuery.isLoading || workspacesQuery.isLoading) {
    return <div className="space-y-3" aria-busy="true" aria-label="Loading workspace profiles">
      <div className="h-16 animate-pulse rounded-lg bg-muted" />
      <div className="h-56 animate-pulse rounded-lg bg-muted" />
    </div>;
  }
  if (profilesQuery.isError || workspacesQuery.isError) {
    return <Card className="space-y-3 p-4 text-sm text-destructive"><p>Could not load project profiles or workspaces.</p><Button size="sm" variant="outline" onClick={()=>{profilesQuery.refetch();workspacesQuery.refetch();}}>Retry</Button></Card>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">Workspace profiles</h3>
          <p className="text-sm text-muted-foreground">Shared configuration by work type. Executions use a published version.</p>
        </div>
        <Button size="sm" disabled={busy || creating || (!!selected && isDirty)} onClick={startCreate}><Plus className="size-4" />Create profile</Button>
      </div>

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(15rem,0.8fr)_minmax(0,1.6fr)]">
        <Card className="overflow-hidden p-0">
          {profiles.length === 0 ? (
            <div className="p-5 text-sm text-muted-foreground">No profiles yet. Create one for analysis, development, testing, or release work.</div>
          ) : (
            <ul className="divide-y divide-border">
              {profiles.map(profile => {
                const config = profile.draftConfig ?? profile.publishedConfig;
                return (
                  <li key={profile.id}>
                    <button
                      type="button"
                      disabled={busy || creating || (!!selected && isDirty)}
                      onClick={() => selectProfile(profile.id)}
                      aria-current={selectedId === profile.id ? "true" : undefined}
                      className={`w-full px-4 py-3 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selectedId === profile.id ? "bg-accent/70" : ""}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{config?.name ?? profile.profileKey}</span>
                        {profile.isPrimary ? <Badge variant="secondary">Primary</Badge> : null}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="capitalize">{config?.taskType ?? "custom"}</span>
                        <span aria-hidden="true">·</span>
                        {profile.draftConfig ? <span className="text-amber-700 dark:text-amber-300">Draft v{profile.draftRevision}</span> : <span>Published v{profile.currentPublishedVersion ?? "—"}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card className="min-w-0 space-y-4 p-4">
          {!selected && !creating ? (
            <div className="flex min-h-48 flex-col items-center justify-center gap-2 text-center">
              <p className="text-sm font-medium">Select a profile to review its baseline</p>
              <p className="max-w-md text-sm text-muted-foreground">Published versions stay fixed. Changes are saved as a draft and become active only after publishing.</p>
            </div>
          ) : (
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{creating ? "New workspace profile" : (form.name || "Workspace profile")}</p>
                  <p className="text-xs text-muted-foreground">
                    {creating ? "Create a draft configuration." : selected?.currentPublishedVersion ? `Published baseline v${selected.currentPublishedVersion}${selected.draftConfig ? ` · draft revision ${selected.draftRevision}` : ""}` : "Unpublished draft"}
                  </p>
                </div>
                {selected && !form.hub ? <Button size="sm" variant="outline" onClick={() => setShowHistory(value => !value)}><History className="size-4" />History</Button> : null}
              </div>

              {stale ? <p role="alert" className="rounded-md border border-border bg-muted p-3 text-sm">This profile changed while you were editing. Your edits are preserved. Discard changes to load the latest revision.</p> : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1.5 text-sm">
                  <span className="text-xs font-medium text-muted-foreground">Profile name</span>
                  <Input value={form.name} maxLength={120} onChange={event => updateForm({name: event.target.value})} placeholder="Backend development" />
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="text-xs font-medium text-muted-foreground">Work type</span>
                  <select value={form.taskType} onChange={event => updateForm({taskType: event.target.value as ProjectWorkspaceProfileConfig["taskType"]})} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <option value="analysis">Analysis</option>
                    <option value="development">Development</option>
                    <option value="testing">Testing</option>
                    <option value="release">Release</option>
                    <option value="custom">Custom</option>
                  </select>
                </label>
                <label className="space-y-1.5 text-sm sm:col-span-2">
                  <span className="text-xs font-medium text-muted-foreground">Description</span>
                  <Input value={form.description ?? ""} maxLength={2000} onChange={event => updateForm({description: event.target.value || null})} placeholder="Which tasks should use this profile?" />
                </label>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-muted-foreground">Repository and workspace scope</legend>
                {workspaces.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">Add a project repository or workspace before assigning one to this profile.</p>
                ) : (
                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                    {workspaces.map(workspace => {
                      const checked = form.repositoryWorkspaceIds.includes(workspace.id);
                      return <label key={workspace.id} className="flex cursor-pointer items-start gap-2 rounded px-2 py-2 text-sm hover:bg-accent/50">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={event => updateForm({repositoryWorkspaceIds: event.target.checked
                            ? [...form.repositoryWorkspaceIds, workspace.id]
                            : form.repositoryWorkspaceIds.filter(id => id !== workspace.id)})}
                          className="mt-0.5 size-4 accent-primary"
                        />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{workspace.name}</span>
                          <span className="block truncate font-mono text-xs text-muted-foreground">{workspace.repoUrl ?? workspace.cwd ?? "Path not configured"}</span>
                        </span>
                      </label>;
                    })}
                  </div>
                )}
              </fieldset>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">Shared instructions</span>
                <Textarea value={form.contextInstructions} maxLength={20000} rows={5} onChange={event => updateForm({contextInstructions: event.target.value})} placeholder="Add instructions shared by tasks using this profile." />
                <span className="block text-xs text-muted-foreground">Do not enter credentials or secrets here.</span>
              </label>

              {section !== "history" ? <WorkspaceResourceEditor config={hub} kind={resourceKinds[section]} disabled={busy} repositories={workspaces.filter(workspace => form.repositoryWorkspaceIds.includes(workspace.id))} onChange={hub => updateForm({hub})}/> : null}
              {section === "policies" ? <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1 text-sm">Token budget<Input type="number" min={500} max={128000} value={hub.tokenBudget} onChange={event => updateForm({hub:{...hub,tokenBudget:Number(event.target.value)}})}/></label>
                <label className="space-y-1 text-sm">Risk level<select className="w-full rounded-md border border-input bg-background px-3 py-2" value={hub.risk} onChange={event => updateForm({hub:{...hub,risk:event.target.value as "standard"|"high"}})}><option value="standard">Standard · local pilot</option><option value="high">High · verified sandbox required</option></select></label>
                <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={hub.separationOfDuties} onChange={event => updateForm({hub:{...hub,separationOfDuties:event.target.checked}})}/>Require separate authors and reviewers</label>
              </div> : null}
              {!form.hub ? <Button size="sm" variant="outline" onClick={() => updateForm({hub})}>Enable registry and governance for this draft</Button> : null}

              {showHistory && selected && !form.hub ? (
                <div className="space-y-2 rounded-md border border-border p-3">
                  <h4 className="text-sm font-medium">Published history</h4>
                  {versionsQuery.isError ? <p role="alert" className="text-sm text-destructive">Could not load published history. Close and reopen History to retry.</p> : null}
                  {versionsQuery.isLoading ? <p className="text-sm text-muted-foreground">Loading versions…</p> : versions.length === 0 ? <p className="text-sm text-muted-foreground">No published versions yet.</p> : (
                    <ol className="divide-y divide-border">
                      {versions.map(version => <li key={version.id} className="py-2 first:pt-0 last:pb-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span className="font-medium">Version {version.version}</span>
                          <time className="text-xs text-muted-foreground">{new Date(version.publishedAt).toLocaleString()}</time>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">{version.changeSummary || "Published profile baseline"}</p>
                      </li>)}
                    </ol>
                  )}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <p className="text-xs text-muted-foreground">
                  {selected?.isPrimary ? "Default project profile" : "This profile is not the default"}
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="ghost" disabled={busy || (!isDirty && !stale)} onClick={() => {
                    if (selected) selectProfile(selected.id);
                    else { setCreating(false); setForm(EMPTY_CONFIG); setBaselineConfig(null); }
                  }}>{creating ? "Cancel" : "Discard changes"}</Button>
                  {creating ? (
                    <Button size="sm" disabled={!form.name.trim() || createProfile.isPending} onClick={() => createProfile.mutate()}><Save className="size-4" />Save draft</Button>
                  ) : selected ? (
                    <>
                      <Button size="sm" variant="outline" disabled={stale || !isDirty || !form.name.trim() || busy} onClick={() => saveDraft.mutate()}><Save className="size-4" />Save draft</Button>
                      {!form.hub ? <Button size="sm" disabled={stale || !selected.draftConfig || isDirty || busy} onClick={() => publish.mutate()}><Send className="size-4" />Publish version</Button> : null}
                    </>
                  ) : null}
                </div>
              </div>
              {selected && (form.hub || selected.publishedConfig?.hub) ? <WorkspaceGovernancePanel projectId={project.id} companyId={project.companyId} profile={selected} dirty={isDirty || stale} onChanged={refreshSelected}/> : null}
            </fieldset>
          )}
        </Card>
      </div>
    </div>
  );
}
