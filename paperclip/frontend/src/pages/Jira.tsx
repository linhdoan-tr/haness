import {useEffect, useState} from "react";
import {Link} from "react-router-dom";
import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {useCompany} from "@/context/CompanyContext";
import {jiraApi, type JiraIssueSummary} from "@/api/jira";
import {projectsApi} from "@/api/projects";
import {describeError} from "@/api/errors";
import {Button} from "@/components/ui/button";

const inputClass =
    "w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50";

export function JiraPage() {
    const {selectedCompanyId} = useCompany();
    const queryClient = useQueryClient();

    const [jql, setJql] = useState("");
    const [results, setResults] = useState<JiraIssueSummary[] | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [projectByKey, setProjectByKey] = useState<Record<string, string>>({});

    const companyId = selectedCompanyId ?? "";

    const connectionQuery = useQuery({
        queryKey: ["jira", "connection", companyId],
        queryFn: () => jiraApi.getConnection(companyId),
        enabled: Boolean(companyId),
    });
    const projectsQuery = useQuery({
        queryKey: ["jira", "projects", companyId],
        queryFn: () => projectsApi.list(companyId),
        enabled: Boolean(companyId),
    });
    const trackedQuery = useQuery({
        queryKey: ["jira", "tracked", companyId],
        queryFn: () => jiraApi.tracked(companyId),
        enabled: Boolean(companyId),
    });

    const connection = connectionQuery.data?.connection ?? null;
    useEffect(() => {
        setJql((v) => v || connection?.defaultJql || "order by updated DESC");
    }, [connection]);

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
            jiraApi.import(companyId, {jiraKey, projectId: projectByKey[jiraKey] || null}),
        onSuccess: (r) => {
            setError(null);
            setNotice(`Pulled ${r.tracked.jiraKey} → ${r.tracked.identifier ?? "task"}.`);
            void queryClient.invalidateQueries({queryKey: ["jira", "tracked", companyId]});
        },
        onError: (err) => {
            setNotice(null);
            setError(describeError(err).body);
        },
    });

    const pushMutation = useMutation({
        mutationFn: () => jiraApi.push(companyId),
        onSuccess: (r) => {
            setError(null);
            setNotice(`Pushed ${r.pushed} status change(s) to Jira.`);
            void queryClient.invalidateQueries({queryKey: ["jira", "tracked", companyId]});
        },
        onError: (err) => {
            setNotice(null);
            setError(describeError(err).body);
        },
    });

    const syncMutation = useMutation({
        mutationFn: () => jiraApi.sync(companyId),
        onSuccess: (r) => {
            setError(null);
            setNotice(`Two-way sync: pushed ${r.pushed}, pulled ${r.pulled} from Jira.`);
            void queryClient.invalidateQueries({queryKey: ["jira", "tracked", companyId]});
        },
        onError: (err) => {
            setNotice(null);
            setError(describeError(err).body);
        },
    });

    if (!companyId) {
        return <div className="mx-auto max-w-3xl p-6 text-sm text-muted-foreground">Select an organization to configure
            Jira.</div>;
    }

    const projects = projectsQuery.data ?? [];
    const tracked = trackedQuery.data?.tracked ?? [];
    const connected = connectionQuery.data?.connected ?? false;

    return (
        <div className="mx-auto max-w-3xl space-y-8 p-6">
            <div>
                <h1 className="text-xl font-semibold">Jira tracking</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                    Connect Jira with an API token, then pull issues in as tracking tasks. Status syncs from Jira when
                    you re-sync.
                </p>
            </div>

            {notice && <div
                className="rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground">{notice}</div>}
            {error && <div role="alert"
                           className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</div>}

            {/* Connection lives on the dedicated Integrations page. */}
            {!connected && (
                <section className="rounded-lg border border-border bg-card p-5">
                    <p className="text-sm text-muted-foreground">
                        No Jira connection yet. Set it up in{" "}
                        <Link to="../integrations"
                              className="font-medium text-foreground underline underline-offset-2">Integrations</Link>,
                        then come back to pull issues.
                    </p>
                </section>
            )}

            {/* Search + pull */}
            <section className="rounded-lg border border-border bg-card p-5 space-y-4">
                <h2 className="text-base font-medium">Jira issues</h2>
                <div className="flex gap-2">
                    <input className={inputClass} placeholder="JQL filter" value={jql}
                           onChange={(e) => setJql(e.target.value)} onKeyDown={(e) => {
                        if (e.key === "Enter") searchMutation.mutate();
                    }}/>
                    <Button onClick={() => searchMutation.mutate()} disabled={!connected || searchMutation.isPending}>
                        {searchMutation.isPending ? "Searching…" : "Search"}
                    </Button>
                </div>
                {!connected && <p className="text-xs text-muted-foreground">Save a connection first.</p>}
                {results && results.length === 0 &&
                    <p className="text-sm text-muted-foreground">No issues match this filter.</p>}
                {results && results.length > 0 && (
                    <ul className="divide-y divide-border rounded-md border border-border">
                        {results.map((issue) => (
                            <li key={issue.key} className="flex items-center gap-3 p-3">
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2 text-sm">
                                        <a href={issue.url} target="_blank" rel="noreferrer"
                                           className="font-medium text-foreground underline-offset-2 hover:underline">{issue.key}</a>
                                        <span className="truncate text-foreground">{issue.summary}</span>
                                    </div>
                                    <div
                                        className="mt-0.5 text-xs text-muted-foreground">{issue.status}{issue.issueType ? ` · ${issue.issueType}` : ""}{issue.assignee ? ` · ${issue.assignee}` : ""}</div>
                                </div>
                                <select
                                    className="rounded-md border border-border bg-transparent px-2 py-1 text-xs"
                                    value={projectByKey[issue.key] ?? ""}
                                    onChange={(e) => setProjectByKey((m) => ({...m, [issue.key]: e.target.value}))}
                                >
                                    <option value="">No project</option>
                                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                                <Button size="sm" variant="outline" onClick={() => importMutation.mutate(issue.key)}
                                        disabled={importMutation.isPending}>
                                    Add to project
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {/* Tracked */}
            <section className="rounded-lg border border-border bg-card p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-medium">Tracked issues ({tracked.length})</h2>
                    <div className="flex gap-2">
                        <Button variant="ghost" size="sm" onClick={() => pushMutation.mutate()}
                                disabled={!connected || pushMutation.isPending || tracked.length === 0}>
                            {pushMutation.isPending ? "Pushing…" : "Push to Jira"}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => syncMutation.mutate()}
                                disabled={!connected || syncMutation.isPending || tracked.length === 0}>
                            {syncMutation.isPending ? "Syncing…" : "Sync now (2-way)"}
                        </Button>
                    </div>
                </div>
                <p className="text-xs text-muted-foreground">
                    Status syncs both ways. Change a task&apos;s status on the board, then Sync to push it to Jira; Sync
                    also pulls Jira&apos;s latest status back.
                </p>
                {tracked.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Nothing tracked yet. Pull an issue above.</p>
                ) : (
                    <ul className="divide-y divide-border rounded-md border border-border">
                        {tracked.map((t) => (
                            <li key={t.jiraKey} className="flex items-center gap-3 p-3 text-sm">
                                <span className="font-mono text-xs text-muted-foreground">{t.identifier ?? "—"}</span>
                                <span className="min-w-0 flex-1 truncate text-foreground">{t.title}</span>
                                <span
                                    className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{t.status}</span>
                                <span className="text-xs text-muted-foreground">Jira: {t.jiraStatus ?? "—"}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}
