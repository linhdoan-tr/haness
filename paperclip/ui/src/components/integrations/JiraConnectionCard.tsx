import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { jiraApi } from "@/api/jira";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";

const inputClass =
  "w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50";

/**
 * Org-level Jira connection config. Shared by the Integrations page and the
 * Jira tracking page so the credentials live in exactly one place.
 */
export function JiraConnectionCard({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const [baseUrl, setBaseUrl] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [defaultJql, setDefaultJql] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connectionQuery = useQuery({
    queryKey: ["jira", "connection", companyId],
    queryFn: () => jiraApi.getConnection(companyId),
    enabled: Boolean(companyId),
  });
  const connection = connectionQuery.data?.connection ?? null;
  const connected = connectionQuery.data?.connected ?? false;

  useEffect(() => {
    if (connection) {
      setBaseUrl((v) => v || connection.baseUrl);
      setEmail((v) => v || connection.email);
      setDefaultJql((v) => v || connection.defaultJql || "");
    }
  }, [connection]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["jira", "connection", companyId] });

  const saveMutation = useMutation({
    mutationFn: () => jiraApi.saveConnection(companyId, { baseUrl, email, token, defaultJql: defaultJql || null }),
    onSuccess: () => { setError(null); setToken(""); setNotice("Jira connection saved."); void invalidate(); },
    onError: (err) => { setNotice(null); setError(describeError(err).body); },
  });
  const testMutation = useMutation({
    mutationFn: () => jiraApi.test(companyId),
    onSuccess: (r) => { setError(null); setNotice(`Connected as ${r.account}.`); },
    onError: (err) => { setNotice(null); setError(describeError(err).body); },
  });

  return (
    <section className="rounded-lg border border-border bg-card p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-medium">Jira</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Connect Jira with an API token to pull issues in for tracking.</p>
        </div>
        <span className={`text-xs ${connected ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`}>
          {connected ? "Connected" : "Not connected"}
        </span>
      </div>

      {notice && <div className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground">{notice}</div>}
      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</div>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="text-xs text-muted-foreground mb-1 block">Jira site URL</label>
          <input className={inputClass} placeholder="https://your-domain.atlassian.net" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">Account email</label>
          <input className={inputClass} placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">API token {connected && <span className="text-muted-foreground/70">(leave blank to keep)</span>}</label>
          <input className={inputClass} type="password" placeholder="Jira API token" value={token} onChange={(e) => setToken(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className="text-xs text-muted-foreground mb-1 block">Default JQL filter (optional)</label>
          <input className={inputClass} placeholder="assignee = currentUser() AND statusCategory != Done" value={defaultJql} onChange={(e) => setDefaultJql(e.target.value)} />
        </div>
      </div>

      <div className="flex gap-2">
        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || !baseUrl || !email || (!token && !connected)}>
          {saveMutation.isPending ? "Saving…" : "Save connection"}
        </Button>
        <Button variant="outline" onClick={() => testMutation.mutate()} disabled={!connected || testMutation.isPending}>
          {testMutation.isPending ? "Testing…" : "Test"}
        </Button>
        {connected && (
          <Button variant="ghost" onClick={() => { jiraApi.deleteConnection(companyId).then(() => invalidate()); }}>
            Disconnect
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Only an instance admin can change the connection. Create a token at id.atlassian.com → Security → API tokens.
      </p>
    </section>
  );
}
