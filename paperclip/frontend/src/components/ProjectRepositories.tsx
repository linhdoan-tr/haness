import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Project, ProjectWorkspace } from "@paperclipai/shared";
import { GitBranch, LockKeyhole } from "lucide-react";
import { projectsApi } from "@/api/projects";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { AddProjectRepositoryButton } from "./AddProjectRepositoryDialog";
import { LegacyProjectRepository } from "./LegacyProjectRepository";
import { Button } from "./ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";

export function ProjectRepositories({ project }: { project: Project }) {
  const client = useQueryClient();
  const [removing, setRemoving] = useState<ProjectWorkspace | null>(null);
  const repositories = project.workspaces.filter(workspace => workspace.repoUrl);
  const remove = useMutation({
    mutationFn: () => projectsApi.removeWorkspace(project.id, removing!.id),
    onSuccess: () => {
      for (const ref of new Set([project.id, project.urlKey])) void client.invalidateQueries({ queryKey: queryKeys.projects.detail(ref) });
      void client.invalidateQueries({ queryKey: queryKeys.projects.all(project.companyId) });
      setRemoving(null);
    },
  });
  return <section aria-label="Repositories" className="min-w-0 space-y-4 py-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1"><h3 className="text-sm font-semibold">Repositories</h3><p className="text-xs text-muted-foreground">Configure source repositories and their base branches for this project.</p></div>
      <AddProjectRepositoryButton project={project} />
    </div>
    {!repositories.length && <p className="text-sm text-muted-foreground">No repositories linked yet. Add a repository to configure its access and base branch.</p>}
    {repositories.map(workspace => <div key={workspace.id} className="flex min-w-0 items-start gap-3 rounded-lg border p-4">
      <GitBranch aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-1"><p className="break-words text-sm font-medium">{workspace.name}</p>
        {workspace.metadata?.githubRepositoryId ? <p className="break-all text-xs text-muted-foreground">{workspace.repoUrl}</p> : <LegacyProjectRepository compact workspace={workspace} projectRef={project.urlKey} />}
        <p className="text-xs text-muted-foreground">Base branch: <span className="font-mono">{workspace.repoRef ?? workspace.defaultRef ?? "Repository default"}</span></p></div>
      {workspace.metadata?.githubRepositoryPrivate === true && <LockKeyhole aria-label="Private repository" className="mt-1 size-4 shrink-0 text-muted-foreground" />}
      <Button type="button" variant="ghost" size="sm" onClick={() => { remove.reset(); setRemoving(workspace); }}>Remove</Button>
    </div>)}
    <AlertDialog open={removing !== null} onOpenChange={open => { if (!open && !remove.isPending) setRemoving(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove repository?</AlertDialogTitle><AlertDialogDescription>Remove {removing?.name} and its source workspace from this project? The remote repository will remain on GitHub.</AlertDialogDescription></AlertDialogHeader>
        {remove.isError && <p role="alert" className="text-sm text-destructive">{describeError(remove.error).body}</p>}
        <AlertDialogFooter><AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel><AlertDialogAction disabled={remove.isPending} onClick={event => { event.preventDefault(); remove.mutate(); }}>{remove.isPending ? "Removing…" : "Remove repository"}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
