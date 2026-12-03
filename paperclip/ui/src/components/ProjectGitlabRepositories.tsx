import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@paperclipai/shared";
import { gitlabApi, type GitlabLinkedRepo } from "@/api/gitlab";
import { describeError } from "@/api/errors";
import { GitlabRepoPicker } from "./integrations/GitlabRepoPicker";
import { Button } from "./ui/button";

const projectReposKey = (companyId: string, projectId: string) => ["gitlab", "project-repos", companyId, projectId] as const;

/** GitLab repositories attached to a project, editable on the project page. */
export function ProjectGitlabRepositories({ project }: { project: Project }) {
  const client = useQueryClient();
  const companyId = project.companyId;
  const reposQuery = useQuery({
    queryKey: projectReposKey(companyId, project.id),
    queryFn: () => gitlabApi.projectRepos(companyId, project.id),
  });
  const saved = reposQuery.data?.repos ?? [];
  const [draft, setDraft] = useState<GitlabLinkedRepo[] | null>(null);

  const save = useMutation({
    mutationFn: () => gitlabApi.setProjectRepos(companyId, project.id, draft ?? saved),
    onSuccess: (r) => {
      client.setQueryData(projectReposKey(companyId, project.id), r);
      setDraft(null);
    },
  });

  const current = draft ?? saved;

  return (
    <section aria-label="GitLab repositories" className="flex min-w-0 flex-col gap-4 py-4">
      <div>
        <h3 className="text-sm font-medium">GitLab repositories</h3>
        <p className="text-(length:--text-micro) text-muted-foreground">Attach GitLab repos to this project for reference.</p>
      </div>
      <GitlabRepoPicker
        companyId={companyId}
        selected={current}
        onChange={(repos) => { setDraft(repos); save.reset(); }}
        disabled={save.isPending}
      />
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        {save.status === "error" && <p role="alert" className="mr-auto text-sm text-destructive">{describeError(save.error).body}</p>}
        {save.isSuccess && <span role="status" className="mr-auto text-sm text-muted-foreground">Changes saved</span>}
        {draft && <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => { setDraft(null); save.reset(); }}>Discard changes</Button>}
        <Button type="button" disabled={!draft || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save changes"}</Button>
      </div>
    </section>
  );
}
