import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@paperclipai/shared";
import { Plus } from "lucide-react";
import { projectsApi } from "@/api/projects";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

type Preview = Awaited<ReturnType<typeof projectsApi.previewRepository>>;

export function AddProjectRepositoryButton({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}><Plus aria-hidden />Add repository</Button>
    {open && <AddProjectRepositoryDialog project={project} onClose={() => setOpen(false)} />}
  </>;
}

function AddProjectRepositoryDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const client = useQueryClient();
  const [url, setUrl] = useState("");
  const [privateRepo, setPrivateRepo] = useState(false);
  const [token, setToken] = useState("");
  const [branch, setBranch] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);
  const add = useMutation({
    mutationFn: () => projectsApi.addRepository(project.id, {
      url: preview!.url, baseBranch: branch.trim(), ...(privateRepo && token.trim() ? { accessToken: token.trim() } : {}),
    }),
    onSuccess: updated => {
      for (const ref of new Set([project.id, project.urlKey])) {
        client.setQueriesData({ queryKey: queryKeys.projects.detail(ref) }, updated);
        void client.invalidateQueries({ queryKey: queryKeys.projects.detail(ref) });
      }
      void client.invalidateQueries({ queryKey: queryKeys.projects.all(project.companyId) });
      onClose();
    },
  });
  const invalidate = () => { generation.current += 1; setPreview(null); setError(""); setLoading(false); add.reset(); };
  async function loadBranches() {
    const current = ++generation.current;
    setLoading(true); setError(""); add.reset();
    try {
      const result = await projectsApi.previewRepository(project.companyId, { url: url.trim(), ...(privateRepo && token.trim() ? { accessToken: token.trim() } : {}) });
      if (generation.current !== current) return;
      if (project.workspaces.some(workspace => workspace.repoUrl?.replace(/\.git\/?$/, "").replace(/\/$/, "").toLowerCase() === result.url.toLowerCase())) {
        setError("This repository is already linked to the project."); return;
      }
      setPreview(result); setBranch(result.defaultBranch);
    } catch (err) { if (generation.current === current) setError(describeError(err).body); }
    finally { if (generation.current === current) setLoading(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !add.isPending) onClose(); }}>
    <DialogContent aria-describedby="add-project-repository-description" className="flex max-h-(--sz-calc-18) flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl" showCloseButton={!add.isPending}>
      <DialogHeader className="shrink-0 border-b px-6 py-5">
        <DialogTitle>Add GitHub repository</DialogTitle>
        <DialogDescription id="add-project-repository-description">Link a repository to {project.name} and choose the base branch for its workspace.</DialogDescription>
      </DialogHeader>
      <form className="flex min-h-0 flex-col" onSubmit={event => { event.preventDefault(); if (preview && branch.trim() && !add.isPending) add.mutate(); }}>
        <fieldset disabled={add.isPending} className="min-h-0 space-y-4 overflow-y-auto px-6 py-5">
          <label className="block space-y-1.5 text-sm font-medium"><span>Repository URL</span><Input type="url" value={url} placeholder="https://github.com/owner/repository" required onChange={event => { invalidate(); setUrl(event.target.value); }} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={privateRepo} onChange={event => { invalidate(); setPrivateRepo(event.target.checked); setToken(""); }} />Private repository</label>
          {privateRepo && <label className="block space-y-1.5 text-sm font-medium"><span>Access token</span><Input aria-label="Access token" type="password" autoComplete="off" required value={token} placeholder="GitHub personal access token" onChange={event => { invalidate(); setToken(event.target.value); }} /><span className="block text-xs font-normal text-muted-foreground">Use a token with access to this repository. It is stored encrypted for project Git operations.</span></label>}
          <Button type="button" size="sm" variant="outline" disabled={!url.trim() || (privateRepo && !token.trim()) || loading} onClick={() => void loadBranches()}>{loading ? "Loading branches…" : preview ? "Refresh branches" : "Load branches"}</Button>
          {preview && <label className="block space-y-1.5 text-sm font-medium"><span>Base branch</span><Input aria-label="Base branch" list="project-repository-branches" required value={branch} onChange={event => { setBranch(event.target.value); add.reset(); }} /><datalist id="project-repository-branches">{preview.branches.map(name => <option key={name} value={name} />)}</datalist><span className="block text-xs font-normal text-muted-foreground">Choose a branch or enter a new branch name. The branch can be created later.{preview.defaultBranch ? ` Repository default: ${preview.defaultBranch}.` : ""}</span></label>}
          {preview?.branchDiscoveryWarning && <p role="status" className="text-xs text-muted-foreground">{preview.branchDiscoveryWarning}</p>}
          {(error || add.isError) && <p role="alert" className="text-sm text-destructive">{error || describeError(add.error).body}</p>}
        </fieldset>
        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button type="button" variant="ghost" disabled={add.isPending} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!preview || !branch.trim() || loading || add.isPending}>{add.isPending ? "Adding repository…" : "Add repository"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
