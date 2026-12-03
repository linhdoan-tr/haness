import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { gitlabApi } from "@/api/gitlab";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";

const inputClass =
  "w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50";

export const gitlabConnectionKey = (companyId: string) => ["gitlab", "connection", companyId] as const;

/** Org-level GitLab connection config (base URL + personal access token). */
export function GitlabConnectionCard({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connectionQuery = useQuery({
    queryKey: gitlabConnectionKey(companyId),
    queryFn: () => gitlabApi.getConnection(companyId),
    enabled: Boolean(companyId),
  });
  const connection = connectionQuery.data?.connection ?? null;
  const connected = connectionQuery.data?.connected ?? false;

  useEffect(() => {
    if (connection) setBaseUrl((v) => v || connection.baseUrl);
  }, [connection]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: gitlabConnectionKey(companyId) });

  const saveMutation = useMutation({
    mutationFn: () => gitlabApi.saveConnection(companyId, { baseUrl: baseUrl.trim() || "https://gitlab.com", token }),
    onSuccess: (r) => {
      setError(null);
      setToken("");
      setNotice(r.connection.accountName ? `Saved. Connected as ${r.connection.accountName}.` : "GitLab connection saved.");
      void invalidate();
    },
    onError: (err) => { setNotice(null); setError(describeError(err).body); },
  });
  const testMutation = useMutation({
    mutationFn: () => gitlabApi.test(companyId),
    onSuccess: (r) => { setError(null); setNotice(`Connected as ${r.account}.`); void invalidate(); },
    onError: (err) => { setNotice(null); setError(describeError(err).body); },
  });

  return (
    <section className="rounded-lg border border-border bg-card p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-medium">GitLab</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Connect GitLab with an access token to attach repositories to projects.</p>
        </div>
        <span className={`text-xs ${connected ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`}>
          {connected ? (connection?.accountName ? `Connected · ${connection.accountName}` : "Connected") : "Not connected"}
        </span>
      </div>

      {notice && <div className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground">{notice}</div>}
      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</div>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">GitLab URL</label>
          <input className={inputClass} placeholder="https://gitlab.com" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">Access token {connected && <span className="text-muted-foreground/70">(leave blank to keep)</span>}</label>
          <input className={inputClass} type="password" placeholder="glpat-…" value={token} onChange={(e) => setToken(e.target.value)} />
        </div>
      </div>

      <div className="flex gap-2">
        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || (!token && !connected)}>
          {saveMutation.isPending ? "Saving…" : "Save connection"}
        </Button>
        <Button variant="outline" onClick={() => testMutation.mutate()} disabled={!connected || testMutation.isPending}>
          {testMutation.isPending ? "Testing…" : "Test"}
        </Button>
        {connected && (
          <Button variant="ghost" onClick={() => { gitlabApi.deleteConnection(companyId).then(() => invalidate()); }}>
            Disconnect
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Only an instance admin can change the connection. Create a personal access token in GitLab → Preferences → Access tokens with the <code>api</code> or <code>read_api</code> scope.
      </p>
    </section>
  );
}
