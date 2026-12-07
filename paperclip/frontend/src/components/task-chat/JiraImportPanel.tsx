import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Search } from "lucide-react";
import type { Project } from "@paperclipai/shared";
import { jiraApi, type JiraIssueSummary, type JiraTrackedIssue } from "@/api/jira";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { Link, useActiveCompanyPrefix } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { InlineBanner } from "@/components/InlineBanner";
import { cn } from "@/lib/utils";

const inputClass =
  "w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50";

/** Query key for the company's tracked Jira issues (matches the Jira page). */
function trackedKey(companyId: string) {
  return ["jira", "tracked", companyId] as const;
}

interface JiraImportPanelProps {
  companyId: string;
  /** Default project the imported tracking task is attached to. */
  defaultProjectId: string;
  projects: Project[];
  /** Fired after a successful import so the dialog can refresh the task list. */
  onImported?: (tracked: JiraTrackedIssue) => void;
  className?: string;
}

/**
 * "From Jira" mode of the New Task dialog: search a Jira site by JQL, see which
 * issues are already tracked in this workspace, and pull the rest in as native
 * tracking tasks. Import is idempotent per Jira key (server-enforced), so an
 * already-tracked key is shown as present instead of offering a duplicate pull.
 */
export function JiraImportPanel({ companyId, defaultProjectId, projects, onImported, className }: JiraImportPanelProps) {
  const queryClient = useQueryClient();
  // "integrations" is not a board-route root, so the auto-prefixing Link leaves
  // "/integrations" unprefixed. Build the company-scoped href explicitly.
  const companyPrefix = useActiveCompanyPrefix();
  const integrationsHref = companyPrefix ? `/${companyPrefix}/integrations` : "/integrations";
  const [jql, setJql] = useState("");
  const [results, setResults] = useState<JiraIssueSummary[] | null>(null);
  const [targetProjectId, setTargetProjectId] = useState(defaultProjectId);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTargetProjectId(defaultProjectId);
  }, [defaultProjectId]);

  const connectionQuery = useQuery({
    queryKey: ["jira", "connection", companyId],
    queryFn: () => jiraApi.getConnection(companyId),
    enabled: Boolean(companyId),
  });
  const trackedQuery = useQuery({
    queryKey: trackedKey(companyId),
    queryFn: () => jiraApi.tracked(companyId),
    enabled: Boolean(companyId),
  });

  const connection = connectionQuery.data?.connection ?? null;
  const connected = connectionQuery.data?.connected ?? false;
  useEffect(() => {
    setJql((v) => v || connection?.defaultJql || "order by updated DESC");
  }, [connection]);

  const trackedByKey = useMemo(() => {
    const map = new Map<string, JiraTrackedIssue>();
    for (const t of trackedQuery.data?.tracked ?? []) map.set(t.jiraKey, t);
    return map;
  }, [trackedQuery.data]);

  const searchMutation = useMutation({
    mutationFn: () => jiraApi.search(companyId, jql.trim() || "order by updated DESC"),
    onSuccess: (r) => {
      setError(null);
      setResults(r.issues);
    },
    onError: (err) => {
      setError(describeError(err).body);
      setResults(null);
    },
  });

  const importMutation = useMutation({
    mutationFn: (jiraKey: string) =>
      jiraApi.import(companyId, { jiraKey, projectId: targetProjectId || null }),
    onSuccess: (r) => {
      setError(null);
      // Reflect the new/updated tracking link and surface it on the Tasks tab.
      queryClient.setQueryData<{ tracked: JiraTrackedIssue[] }>(trackedKey(companyId), (prev) => {
        const next = (prev?.tracked ?? []).filter((t) => t.jiraKey !== r.tracked.jiraKey);
        return { tracked: [r.tracked, ...next] };
      });
      void queryClient.invalidateQueries({ queryKey: trackedKey(companyId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.issues.list(companyId) });
      onImported?.(r.tracked);
    },
    onError: (err) => setError(describeError(err).body),
  });
  const importingKey = importMutation.isPending ? importMutation.variables : null;

  if (!connected) {
    return (
      <div className={cn("space-y-3", className)}>
        <InlineBanner tone="info">
          Chưa kết nối Jira cho tổ chức này. Thiết lập trong{" "}
          <Link to={integrationsHref} className="font-medium underline underline-offset-2">
            Integrations
          </Link>{" "}
          rồi quay lại để kéo task về.
        </InlineBanner>
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">Lọc Jira (JQL)</label>
        <div className="flex gap-2">
          <input
            className={inputClass}
            placeholder="order by updated DESC"
            value={jql}
            onChange={(e) => setJql(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") searchMutation.mutate();
            }}
          />
          <Button onClick={() => searchMutation.mutate()} disabled={searchMutation.isPending}>
            <Search className="size-4" />
            {searchMutation.isPending ? "Đang tìm…" : "Tìm"}
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">Kéo vào project</label>
        <select
          className="h-9 w-full rounded-md border border-border bg-transparent px-3 text-sm outline-none focus:ring-1 focus:ring-ring"
          value={targetProjectId}
          onChange={(e) => setTargetProjectId(e.target.value)}
        >
          <option value="">Không gắn project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {results && results.length === 0 && (
        <p className="text-sm text-muted-foreground">Không có issue nào khớp bộ lọc.</p>
      )}

      {results && results.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {results.map((issue) => {
            const tracked = trackedByKey.get(issue.key);
            return (
              <li key={issue.key} className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm">
                    <a
                      href={issue.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline"
                    >
                      {issue.key}
                      <ExternalLink className="size-3 text-muted-foreground" />
                    </a>
                    <span className="truncate text-foreground">{issue.summary}</span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">
                    {issue.status}
                    {issue.issueType ? ` · ${issue.issueType}` : ""}
                    {issue.assignee ? ` · ${issue.assignee}` : ""}
                  </div>
                </div>
                {tracked ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="size-3.5" />
                      Đã có trong workspace
                    </span>
                    {tracked.identifier ? (
                      <Link
                        to={`/issues/${tracked.identifier}`}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        Mở {tracked.identifier}
                      </Link>
                    ) : null}
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => importMutation.mutate(issue.key)}
                    disabled={importMutation.isPending}
                  >
                    {importingKey === issue.key ? "Đang kéo…" : "Kéo về"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!results && !searchMutation.isPending && (
        <p className="text-sm text-muted-foreground">
          Nhập JQL rồi bấm Tìm để xem các issue Jira. Issue đã kéo về sẽ hiện “Đã có trong workspace”.
        </p>
      )}
    </div>
  );
}
