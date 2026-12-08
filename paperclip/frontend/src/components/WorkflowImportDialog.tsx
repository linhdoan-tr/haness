import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { workflowImportBundleSchema, importWorkflowsSchema, type WorkflowImportBundle } from "@paperclipai/shared";
import { workflowDefinitionsApi, type WorkflowDefinition } from "@/api/workflow-definitions";
import { agentsApi } from "@/api/agents";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { suggestWorkflowAgentBinding } from "@/lib/workflow-agent-binding";
import { useToastActions } from "@/context/ToastContext";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { NativeSelect } from "./ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./ui/dialog";

export function WorkflowImportDialog({ companyId, existing, onClose }: { companyId: string; existing: WorkflowDefinition[]; onClose: () => void }) {
    const queryClient = useQueryClient();
    const { pushToast } = useToastActions();
    const [bundle, setBundle] = useState<WorkflowImportBundle | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [bindings, setBindings] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);
    const [reading, setReading] = useState(false);
    const agents = useQuery({ queryKey: queryKeys.agents.list(companyId), queryFn: () => agentsApi.list(companyId) });
    const chosen = bundle?.workflows.filter(workflow => selected.has(workflow.key)) ?? [];
    const roles = [...new Set(chosen.flatMap(workflow => workflow.graph.nodes.map(node => node.role).filter(Boolean)))];
    const roleBinding = (role: string) => Object.prototype.hasOwnProperty.call(bindings, role) ? bindings[role]! : suggestWorkflowAgentBinding(role, agents.data ?? []);
    const conflicts = chosen.filter(workflow => existing.some(item => item.name.trim().toLowerCase() === workflow.name.trim().toLowerCase()));
    const mutation = useMutation({
        mutationFn: async () => {
            const input = importWorkflowsSchema.parse({ bundle: { format: "paperclip-workflows", version: 1, workflows: chosen }, bindings: Object.fromEntries(roles.filter(role => roleBinding(role)).map(role => [role, roleBinding(role)])) });
            return workflowDefinitionsApi.importBundle(companyId, input);
        },
        onSuccess: async result => {
            await queryClient.invalidateQueries({ queryKey: ["workflowDefinitions", "list", companyId] });
            pushToast({ title: "Workflows imported", body: `${result.workflows.length} drafts created. ${result.warnings.length ? "Some roles are unbound; review agent assignments in the designer." : "Review the drafts before publishing."}`, tone: "success" });
            onClose();
        },
        onError: error => setError(error instanceof Error && error.name === "ZodError" ? error.message : describeError(error).body),
    });
    async function read(files: File[]) {
        setReading(true); setError(null); setBundle(null); setBindings({}); setSelected(new Set());
        try {
            if (files.length > 30 || files.reduce((size, file) => size + file.size, 0) > 1024 * 1024) throw new Error("Select at most 30 JSON files with a combined size up to 1 MiB.");
            const imported = await Promise.all(files.map(async file => {
                let value: unknown;
                try { value = JSON.parse(await file.text()); } catch { throw new Error(`${file.name}: invalid JSON.`); }
                const parsed = workflowImportBundleSchema.safeParse(value);
                if (!parsed.success) throw new Error(`${file.name}: ${parsed.error.issues.slice(0, 8).map(issue => `${issue.path.join(".")}: ${issue.message}`).join("\n")}`);
                return parsed.data.workflows;
            }));
            const parsed = workflowImportBundleSchema.safeParse({ format: "paperclip-workflows", version: 1, workflows: imported.flat() });
            if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join("\n"));
            setBundle(parsed.data); setSelected(new Set(parsed.data.workflows.map(workflow => workflow.key)));
        } catch (error) { setError(error instanceof Error ? error.message : "Could not read the workflow files."); }
        finally { setReading(false); }
    }
    const busy = reading || mutation.isPending;
    return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="sm:max-w-4xl max-h-dvh overflow-y-auto">
        <DialogHeader><DialogTitle>Import workflows</DialogTitle><DialogDescription>Upload JSON, review the graph and assign local agents by role. Import creates drafts only; it does not execute, publish or overwrite existing workflows.</DialogDescription></DialogHeader>
        <div className="space-y-4">
            <div className="flex flex-wrap gap-3 text-sm"><a className="underline" href="/workflow-templates/sdlc/all-workflows.json" download>Download SDLC workflow pack</a><a className="underline" href="/workflow-templates/sdlc/README.md" download>Setup guide</a><a className="underline" href="/workflow-templates/sdlc-workflows.zip" download>All files (ZIP)</a></div>
            <Input type="file" accept=".json,application/json" multiple aria-label="Workflow JSON files" disabled={busy} onChange={event => { const files = Array.from(event.target.files ?? []); if (files.length) void read(files); event.target.value = ""; }}/>
            {reading && <p role="status" className="text-sm text-muted-foreground">Validating workflow files…</p>}
            {error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">{error}</p>}
            {bundle && <>
                <h3 className="text-sm font-semibold">Preview · {chosen.length} of {bundle.workflows.length} workflows selected</h3>
                {bundle.workflows.map(workflow => <section key={workflow.key} className="rounded-lg border border-border p-3 space-y-2">
                    <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={selected.has(workflow.key)} disabled={busy} onChange={event => setSelected(previous => { const next = new Set(previous); if (event.target.checked) next.add(workflow.key); else next.delete(workflow.key); return next; })}/>{workflow.taskType} · {workflow.graph.nodes.length} nodes</label>
                    <Input aria-label={`Workflow name: ${workflow.key}`} value={workflow.name} disabled={busy} onChange={event => setBundle(previous => previous ? { ...previous, workflows: previous.workflows.map(item => item.key === workflow.key ? { ...item, name: event.target.value } : item) } : null)}/>
                    <p className="text-xs text-muted-foreground">{workflow.description}</p>
                    <details><summary className="cursor-pointer text-xs">Nodes, branches and commands</summary><div className="mt-2 space-y-1 text-xs">{workflow.graph.nodes.map(node => <p key={node.id}>{node.name} · {node.type}{node.role ? ` · ${node.role}` : ""}{node.command ? <code className="ml-2 break-all">{node.command}</code> : null}{node.integration ? <code className="ml-2 break-all">{node.integration.method} {node.integration.url}</code> : null}</p>)}{workflow.graph.edges.map(edge => <p key={edge.id} className="text-muted-foreground">{edge.from} → {edge.to}{edge.label ? ` (${edge.label})` : ""}</p>)}</div></details>
                </section>)}
                {conflicts.length > 0 && <p role="alert" className="text-sm text-destructive">Existing names: {conflicts.map(workflow => workflow.name).join(", ")}. Rename or deselect these workflows.</p>}
                <h3 className="text-sm font-semibold">Agent bindings by role (optional)</h3>
                <p className="text-xs text-muted-foreground">A unique healthy imported DSH agent is suggested by its workflow-role marker. Review or change these bindings. Unbound roles remain editable drafts; BMAD follows the bound agent's saved role, not its name.</p>
                {agents.isError && <p role="alert" className="text-sm text-destructive">{describeError(agents.error).body} <Button variant="outline" size="sm" onClick={() => void agents.refetch()}>Retry agents</Button></p>}
                {roles.map(role => <label key={role} className="flex flex-wrap items-center gap-2 text-sm"><span className="min-w-24">{role}</span><NativeSelect aria-label={`Agent for ${role}`} disabled={busy || agents.isPending} value={roleBinding(role)} onChange={event => setBindings(previous => ({ ...previous, [role]: event.target.value }))}><option value="">Unassigned — configure later</option>{(agents.data ?? []).filter(agent => !["terminated", "pending_approval"].includes(agent.status)).map(agent => <option key={agent.id} value={agent.id}>{agent.name} · {agent.role} · {agent.adapterType}</option>)}</NativeSelect></label>)}
            </>}
        </div>
        <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !chosen.length || !!conflicts.length} onClick={() => { setError(null); mutation.mutate(); }}>{mutation.isPending ? "Importing…" : `Import ${chosen.length || ""} drafts`}</Button></DialogFooter>
    </DialogContent></Dialog>;
}
