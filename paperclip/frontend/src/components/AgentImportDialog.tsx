import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { agentImportBundleSchema, agentImportHirePayload, AGENT_ROLE_LABELS, type AgentImportBundle } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./ui/dialog";

type Outcome = { status: "created" | "approval" | "error"; detail: string };

/** Import through ordinary hires, retaining per-agent results after partial failures. */
export function AgentImportDialog({ companyId, onClose }: { companyId: string; onClose: () => void }) {
    const cache = useQueryClient();
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const agents = useQuery({ queryKey: queryKeys.agents.list(companyId), queryFn: () => agentsApi.list(companyId) });
    const [bundle, setBundle] = useState<AgentImportBundle | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [current, setCurrent] = useState("");
    const [manager, setManager] = useState("");
    const [gateway, setGateway] = useState("");
    const [model, setModel] = useState("");
    const done = (key: string) => outcomes[key]?.status === "created" || outcomes[key]?.status === "approval";
    const pending = bundle?.agents.filter(agent => selected.has(agent.key) && !done(agent.key)) ?? [];
    const conflicts = pending.filter(entry => agents.data?.some(agent => agent.name.trim().toLowerCase() === entry.name.trim().toLowerCase()));
    async function read(files: File[]) {
        setBusy(true); setError(null); setBundle(null); setOutcomes({}); setSelected(new Set());
        try {
            if (files.length > 30 || files.reduce((size, file) => size + file.size, 0) > 1024 * 1024) throw new Error("Select at most 30 JSON files totaling 1 MiB.");
            const entries = [];
            for (const file of files) {
                let raw: unknown;
                try { raw = JSON.parse(await file.text()); } catch { throw new Error(`${file.name}: invalid JSON.`); }
                const parsed = agentImportBundleSchema.safeParse(raw);
                if (!parsed.success) throw new Error(`${file.name}: ${parsed.error.issues.slice(0, 8).map(issue => `${issue.path.join(".")}: ${issue.message}`).join("\n")}`);
                entries.push(...parsed.data.agents);
            }
            const parsed = agentImportBundleSchema.parse({ format: "paperclip-agents", version: 1, agents: entries });
            if (mounted.current) { setBundle(parsed); setSelected(new Set(parsed.agents.map(agent => agent.key))); }
        } catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : "Could not read agent files."); }
        finally { if (mounted.current) setBusy(false); }
    }
    async function importAgents(validated: AgentImportBundle) {
        setError(null);
        if (gateway.trim()) {
            try { const url = new URL(gateway.trim()); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(); }
            catch { setError("Gateway URL must be an HTTP(S) URL without credentials, query parameters or fragments."); return; }
        }
        if (model.trim().length > 120) { setError("Model must be at most 120 characters."); return; }
        if (!pending.length || agents.isFetching || agents.isError || conflicts.length) return;
        setBusy(true);
        try {
            for (const entry of validated.agents.filter(entry => selected.has(entry.key) && !done(entry.key))) {
                if (!mounted.current) break;
                setCurrent(entry.name);
                try {
                    const result = await agentsApi.hire(companyId, agentImportHirePayload(entry, { reportsTo: manager || undefined, gatewayBaseUrl: gateway.trim() || undefined, model: model.trim() || undefined }));
                    if (mounted.current) setOutcomes(previous => ({ ...previous, [entry.key]: { status: result.approval ? "approval" : "created", detail: result.approval ? `Created · approval required (${result.agent.id})` : `Created (${result.agent.id})` } }));
                } catch (error) {
                    if (mounted.current) { setOutcomes(previous => ({ ...previous, [entry.key]: { status: "error", detail: describeError(error).body } })); setError("Import stopped. Earlier successful hires are retained. Inspect the agent list before retrying a failed request; server-side preparation may have partially completed."); }
                    break;
                }
            }
        } finally {
            await cache.invalidateQueries({ queryKey: queryKeys.agents.list(companyId) });
            if (mounted.current) { setBusy(false); setCurrent(""); }
        }
    }
    const results = Object.values(outcomes);
    return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="sm:max-w-4xl max-h-dvh overflow-y-auto">
        <DialogHeader><DialogTitle>Import DeepSeek Harness agents</DialogTitle><DialogDescription>Preview portable role definitions, then create agents through the standard hiring flow. Existing agents are never overwritten. Company permissions, approval and setup checks still apply.</DialogDescription></DialogHeader>
        <div className="space-y-4">
            <div className="flex flex-wrap gap-3 text-sm"><a href="/agent-templates/sdlc/all-agents.json" download className="underline">Download SDLC agents</a><a href="/agent-templates/sdlc/README.md" download className="underline">Setup guide</a><a href="/agent-templates/sdlc-agents.zip" download className="underline">Individual files (ZIP)</a></div>
            <Input type="file" multiple accept=".json,application/json" aria-label="Agent JSON files" disabled={busy} onChange={event => { const files = Array.from(event.target.files ?? []); if (files.length) void read(files); event.target.value = ""; }}/>
            {error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">{error}</p>}
            {agents.isError && <p role="alert" className="text-sm text-destructive">{describeError(agents.error).body} <Button variant="outline" size="sm" onClick={() => void agents.refetch()}>Retry agent list</Button></p>}
            {bundle && <>
                <p className="text-sm">All agents use <strong>DeepSeek Harness</strong>. Kiro credentials come from the executing user's personal profile. Timer heartbeats are disabled; workflow/on-demand execution remains available after normal setup and approval.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-sm">Reports to<NativeSelect value={manager} disabled={busy} onChange={event => setManager(event.target.value)}><option value="">No manager — subject to company policy</option>{(agents.data ?? []).filter(agent => !["terminated", "pending_approval"].includes(agent.status)).map(agent => <option key={agent.id} value={agent.id}>{agent.name} · {agent.role}</option>)}</NativeSelect></label>
                    <label className="space-y-1 text-sm">Default model (optional)<Input value={model} disabled={busy} placeholder="Use DeepSeek Harness default" onChange={event => setModel(event.target.value)}/></label>
                    <label className="space-y-1 text-sm sm:col-span-2">Gateway base URL (optional)<Input value={gateway} disabled={busy} placeholder="Use server PAPERCLIP_DSH_GATEWAY_URL" onChange={event => setGateway(event.target.value)}/></label>
                </div>
                <p className="text-xs text-muted-foreground">Imports run sequentially, not as one atomic transaction. Completed hires are kept if a later request fails. Pending approvals are created agents, not ready-to-run agents.</p>
                <p role="status" className="text-sm">{busy ? `Processing ${current || "files"}…` : `${results.filter(result => result.status !== "error").length} created · ${results.filter(result => result.status === "approval").length} awaiting approval · ${pending.length} selected remaining`}</p>
                {bundle.agents.map(entry => <section key={entry.key} className="space-y-2 rounded-lg border border-border p-3">
                    <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={selected.has(entry.key)} disabled={busy || done(entry.key)} onChange={event => setSelected(previous => { const next = new Set(previous); if (event.target.checked) next.add(entry.key); else next.delete(entry.key); return next; })}/>{entry.workflowRole} · {AGENT_ROLE_LABELS[entry.role]}</label>
                    <Input aria-label={`Agent name: ${entry.key}`} value={entry.name} disabled={busy || done(entry.key)} onChange={event => setBundle(previous => previous ? { ...previous, agents: previous.agents.map(agent => agent.key === entry.key ? { ...agent, name: event.target.value } : agent) } : null)}/>
                    <p className="text-xs text-muted-foreground">{entry.capabilities}</p>
                    <details><summary className="cursor-pointer text-xs">View AGENTS.md instructions</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{entry.instructions}</pre></details>
                    {outcomes[entry.key] && <p className={outcomes[entry.key]!.status === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{outcomes[entry.key]!.detail}</p>}
                </section>)}
                {conflicts.length > 0 && <p role="alert" className="text-sm text-destructive">Existing names: {conflicts.map(entry => entry.name).join(", ")}. Rename or deselect these definitions.</p>}
            </>}
        </div>
        <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>Close</Button><Button disabled={busy || !pending.length || !!conflicts.length || agents.isFetching || agents.isError} onClick={() => {
            const parsed = agentImportBundleSchema.safeParse(bundle);
            if (!parsed.success) { setError(parsed.error.issues.map(issue => issue.message).join("\n")); return; }
            void importAgents(parsed.data);
        }}>Import {pending.length || ""} agents</Button></DialogFooter>
    </DialogContent></Dialog>;
}
