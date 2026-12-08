import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@paperclipai/shared";
import { bmadApi } from "@/api/bmad";
import { describeError } from "@/api/errors";
import { parseBmadCapabilities } from "@/lib/bmad-capabilities";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/** Inspect role-supplied methods separately from assignable library skills. */
export function BmadRoleSkills({ agent, companyId }: { agent: Agent; companyId?: string }) {
    const query = useQuery({
        queryKey: ["agents", "bmad", agent.id, agent.role, agent.adapterType, companyId],
        queryFn: () => bmadApi.get(agent.id, companyId),
    });
    const data = query.data;
    const parsed = useMemo(() => {
        if (!data?.role) return null;
        try { return { ...parseBmadCapabilities(data.role.persona, data.files), error: null }; }
        catch (error) { return { commands: [], resources: [], error: error instanceof Error ? error.message : "Could not read the role definition." }; }
    }, [data]);
    return <section aria-label="BMAD role capabilities" className="rounded-xl border border-border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-base font-semibold">Skills from BMAD role</h2>{data && <Badge variant="outline">BMAD {data.version}</Badge>}</div>
        <p className="text-sm text-muted-foreground">Role methods are inherited from BMAD. Additional library skills are managed separately below; changing a skill assignment does not change the BMAD role bundle.</p>
        {query.isPending && <p role="status" className="text-sm text-muted-foreground">Loading role capabilities…</p>}
        {query.isError && <div role="alert" className="text-sm text-destructive">{describeError(query.error).body} <Button variant="outline" size="sm" onClick={() => void query.refetch()}>Retry</Button></div>}
        {data && !data.role && <p className="text-sm text-muted-foreground">This agent has no BMAD role. Assign one in the BMAD-METHOD panel to see its capabilities here.</p>}
        {data?.role && <>
            <div><p className="text-sm font-medium">{data.role.title} · {data.role.name}</p><p className="mt-1 text-sm text-muted-foreground">{data.role.whenToUse}</p></div>
            <p className="text-xs text-muted-foreground">{data.supported ? "Configured for loading through DeepSeek Harness on execution. This is not proof that a run has loaded the assets." : "This runtime does not automatically load the BMAD bundle. The capabilities below describe the role definition."}</p>
            {parsed?.error && <p role="alert" className="text-sm text-destructive">{parsed.error} You can still inspect the source definition below.</p>}
            {parsed && !parsed.error && <>
                <div className="space-y-2"><h3 className="text-sm font-semibold">Commands ({parsed.commands.length})</h3>
                    <p className="text-xs text-muted-foreground">These are BMAD prompt commands, not separate tools or one-click executions.</p>
                    <div className="divide-y divide-border rounded-lg border border-border">{parsed.commands.map(command => <div key={command.name} className="p-3"><code className="text-sm font-medium">{command.name}</code><p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{command.description}</p></div>)}</div>
                </div>
                <div className="space-y-3"><h3 className="text-sm font-semibold">Role resources ({parsed.resources.length})</h3>
                    {[...new Set(parsed.resources.map(resource => resource.category))].map(category => <details key={category} className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">{category} ({parsed.resources.filter(resource => resource.category === category).length})</summary><ul className="mt-2 space-y-2">{parsed.resources.filter(resource => resource.category === category).map(resource => <li key={resource.path} className="text-xs"><code className="break-all">{resource.path}</code><span className={resource.available ? "ml-2 text-muted-foreground" : "ml-2 text-destructive"}>{resource.available ? "In bundle" : "Missing from bundle"}</span></li>)}</ul></details>)}
                </div>
            </>}
            <details className="border-t border-border pt-3"><summary className="cursor-pointer text-sm font-medium">Full persona &amp; instructions · {data.role.agentPath}</summary><pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-xs">{data.role.persona}</pre></details>
        </>}
    </section>;
}
