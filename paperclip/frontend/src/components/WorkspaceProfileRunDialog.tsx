import { workspaceHubApi } from "@/api/workspace-hub";
import { WorkspaceContextEvidence } from "./WorkspaceEffectiveContext";
import { describeError } from "@/api/errors";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { StartAgentTaskRunInput } from "@paperclipai/shared";
import { projectsApi } from "@/api/projects";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function WorkspaceProfileRunDialog({ projectId, companyId, taskId, pending, onClose, onRun }: {
  projectId: string; companyId: string; taskId: string; pending: boolean; onClose: () => void; onRun: (input: StartAgentTaskRunInput) => void;
}) {
  const [profileId, setProfileId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const profiles = useQuery({ queryKey: ["projectWorkspaceProfiles", projectId], queryFn: () => projectsApi.listWorkspaceProfiles(projectId, companyId) });
  const versions = useQuery({ queryKey: ["projectWorkspaceProfiles", projectId, profileId, "versions"], queryFn: () => projectsApi.listWorkspaceProfileVersions(projectId, profileId, companyId), enabled: !!profileId });
  const workspaces = useQuery({ queryKey: ["projectWorkspaces", projectId], queryFn: () => projectsApi.listWorkspaces(projectId, companyId) });
  const published = (profiles.data ?? []).filter(profile => profile.currentPublishedVersion !== null);
  const selectedVersion = (versions.data ?? []).find(version => version.id === versionId);
  const scope = selectedVersion?.config.repositoryWorkspaceIds ?? [];
  const sources = (workspaces.data ?? []).filter(workspace => scope.includes(workspace.id));
  const selectedRepositoryId = repositoryId || (scope.length === 1 ? scope[0] : "");
  const missingSource = !!profileId && sources.length !== scope.length;
  const source = sources.find(workspace => workspace.id === selectedRepositoryId);
  const error = profiles.isError || workspaces.isError || (!!profileId && versions.isError);
  const loading = profiles.isPending || workspaces.isPending || (!!profileId && versions.isPending);
  const context = useMutation({mutationFn: () => workspaceHubApi.preview(projectId, companyId, {versionId, repositoryWorkspaceId:selectedRepositoryId, taskId, role:"developer"})});
  const matchesContext = context.data?.manifest.versionId === versionId && context.data?.manifest.taskId === taskId && context.data?.manifest.repositories.some(repository => repository.id === selectedRepositoryId);
  const primaryRequiresContext = (profiles.data ?? []).some(profile => profile.isPrimary && !!profile.publishedConfig?.hub);
  const invalid = (!profileId && primaryRequiresContext) || (!!profileId && (!selectedVersion || !source?.cwd || missingSource || (!!selectedVersion.config.hub && (!matchesContext || !!context.data?.manifest.blockers.length))));

  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader><DialogTitle>Run workspace</DialogTitle></DialogHeader>
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">Choose a published baseline for this run. Its instructions and repository selection are recorded in execution history.</p>
        {error ? <p role="alert" className="text-sm text-destructive">Could not load workspace configuration. Close and try again.</p> : null}
        <div className="space-y-1.5">
          <Label htmlFor="run-profile">Workspace profile</Label>
          <NativeSelect id="run-profile" value={profileId} disabled={pending || loading} onChange={event => { setProfileId(event.target.value); setVersionId(""); setRepositoryId(""); context.reset(); }}>
            <option value="">Project defaults</option>
            {published.map(profile => <option key={profile.id} value={profile.id}>{profile.publishedConfig?.name ?? profile.profileKey}</option>)}
          </NativeSelect>
          {!profileId ? <p className="text-xs text-muted-foreground">Uses the task's existing repository settings without a profile baseline.</p> : null}
        </div>
        {profileId ? <>
          <div className="space-y-1.5">
            <Label htmlFor="run-profile-version">Published version</Label>
            <NativeSelect id="run-profile-version" value={versionId} disabled={pending || versions.isPending} onChange={event => { setVersionId(event.target.value); setRepositoryId(""); context.reset(); }}>
              <option value="">Select a version</option>
              {(versions.data ?? []).map(version => <option key={version.id} value={version.id}>v{version.version} — {version.config.name}</option>)}
            </NativeSelect>
          </div>
          {selectedVersion ? <>
            <div className="space-y-1.5">
              <Label htmlFor="run-profile-repository">Execution repository</Label>
              <NativeSelect id="run-profile-repository" value={selectedRepositoryId} disabled={pending} onChange={event => {setRepositoryId(event.target.value); context.reset();}}>
                <option value="">Select a repository</option>
                {sources.map(workspace => <option key={workspace.id} value={workspace.id} disabled={!workspace.cwd}>{workspace.name}{!workspace.cwd ? " (local directory required)" : ""}</option>)}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">Each run works in an isolated copy of one selected directory.</p>
              {missingSource || !scope.length ? <p role="alert" className="text-xs text-destructive">This version has missing or empty repository scope. Publish an updated profile to continue.</p> : null}
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-3">
              <p className="text-xs font-medium text-muted-foreground">Shared instructions</p>
              <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm">{selectedVersion.config.contextInstructions || "No additional instructions."}</p>
            </div>
          </> : null}
        </> : null}
        {selectedVersion?.config.hub ? <div className="space-y-4 border-t border-border pt-4"><Button variant="outline" disabled={!selectedRepositoryId || context.isPending} onClick={() => context.mutate()}>{context.isPending ? "Resolving…" : "Verification Effective Context"}</Button>{context.isError ? <p role="alert" className="text-sm text-destructive">{describeError(context.error).body}</p> : null}{matchesContext && context.data ? <WorkspaceContextEvidence preview={context.data}/> : null}</div> : null}
        {!profileId && primaryRequiresContext ? <p role="alert" className="text-sm text-destructive">This project requires a Hub baseline. Select a published profile and validate its context before starting.</p> : null}
      </div>
      <DialogFooter className="sm:justify-between">
        <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button disabled={pending || loading || error || invalid} onClick={() => onRun(profileId ? { workspaceProfileVersionId: versionId, repositoryWorkspaceId: selectedRepositoryId, ...(selectedVersion?.config.hub && context.data ? {contextPreviewId:context.data.id,contextPreviewHash:context.data.hash} : {}) } : {})}>{pending ? "Starting…" : "Run task"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
