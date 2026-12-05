import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { gitlabApi, type GitlabLinkedRepo } from "@/api/gitlab";
import { describeError } from "@/api/errors";
import { gitlabConnectionKey } from "./GitlabConnectionCard";
import { Button } from "@/components/ui/button";

const inputClass =
  "w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50";

function toLinked(repo: { id: string; name: string; pathWithNamespace: string; webUrl: string | null }): GitlabLinkedRepo {
  return { gitlabProjectId: repo.id, name: repo.name, pathWithNamespace: repo.pathWithNamespace, webUrl: repo.webUrl };
}

/**
 * Multi-select of GitLab repositories for a project. Controlled: `selected` is
 * the current set, `onChange` returns the next set. Repo identity is the GitLab
 * project id. When GitLab is not connected, points the user to Integrations.
 */
export function GitlabRepoPicker({
  companyId,
  selected,
  onChange,
  disabled,
  onNavigateAway,
}: {
  companyId: string;
  selected: GitlabLinkedRepo[];
  onChange: (repos: GitlabLinkedRepo[]) => void;
  disabled?: boolean;
  /** Called when the user follows a link out of the current view (e.g. to Integrations), so a host dialog can close itself instead of lingering over the new page. */
  onNavigateAway?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [submitted, setSubmitted] = useState("");
  // Build an absolute, company-prefixed link. A relative "../integrations" is
  // wrong here: this picker renders inside dialogs/pages mounted at different
  // route depths, so the parent segment it strips is not predictable.
  const { companyPrefix } = useParams<{ companyPrefix?: string }>();
  const integrationsPath = companyPrefix ? `/${companyPrefix}/integrations` : "/integrations";

  const connectionQuery = useQuery({
    queryKey: gitlabConnectionKey(companyId),
    queryFn: () => gitlabApi.getConnection(companyId),
    enabled: Boolean(companyId),
  });
  const connected = connectionQuery.data?.connected ?? false;

  const reposQuery = useQuery({
    queryKey: ["gitlab", "repositories", companyId, submitted],
    queryFn: () => gitlabApi.repositories(companyId, submitted || undefined),
    enabled: Boolean(companyId) && connected,
    staleTime: 30_000,
  });

  const selectedIds = new Set(selected.map((r) => r.gitlabProjectId));
  const toggle = (repo: GitlabLinkedRepo) => {
    if (selectedIds.has(repo.gitlabProjectId)) {
      onChange(selected.filter((r) => r.gitlabProjectId !== repo.gitlabProjectId));
    } else {
      onChange([...selected, repo]);
    }
  };

  if (connectionQuery.isLoading) {
    return <p className="text-sm text-muted-foreground">Loading GitLab…</p>;
  }

  if (!connected) {
    return (
      <p className="text-sm text-muted-foreground">
        Connect GitLab in{" "}
        <Link to={integrationsPath} className="font-medium text-foreground underline underline-offset-2" onClick={() => onNavigateAway?.()}>Integrations</Link>{" "}
        to attach repositories.
      </p>
    );
  }

  const results = reposQuery.data?.repositories ?? [];

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex gap-2">
        <input
          className={inputClass}
          placeholder="Search GitLab repositories"
          value={search}
          disabled={disabled}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setSubmitted(search.trim()); } }}
        />
        <Button type="button" variant="outline" disabled={disabled || reposQuery.isFetching} onClick={() => setSubmitted(search.trim())}>
          {reposQuery.isFetching ? "…" : "Search"}
        </Button>
      </div>

      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((repo) => (
            <span key={repo.gitlabProjectId} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-foreground">
              {repo.pathWithNamespace}
              <button type="button" aria-label={`Remove ${repo.pathWithNamespace}`} className="text-muted-foreground hover:text-foreground" disabled={disabled} onClick={() => toggle(repo)}>×</button>
            </span>
          ))}
        </div>
      )}

      {reposQuery.isError && (
        <p role="alert" className="text-xs text-destructive">{describeError(reposQuery.error).body}</p>
      )}

      {results.length > 0 ? (
        <ul className="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border">
          {results.map((repo) => {
            const checked = selectedIds.has(repo.id);
            return (
              <li key={repo.id}>
                <label className="flex cursor-pointer items-center gap-3 p-2.5 text-sm hover:bg-accent/50">
                  <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggle(toLinked(repo))} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{repo.pathWithNamespace}</span>
                    {repo.description && <span className="block truncate text-xs text-muted-foreground">{repo.description}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        !reposQuery.isFetching && <p className="text-xs text-muted-foreground">{submitted ? "No repositories match." : "No repositories found for this token."}</p>
      )}
    </div>
  );
}
