import { useEffect, useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AGENT_ROLES, AGENT_ROLE_LABELS, BMAD_ROLES, isBmadRole, type Agent, type AgentRole } from "@paperclipai/shared";
import { BookOpen } from "lucide-react";
import { agentsApi } from "@/api/agents";
import { describeError } from "@/api/errors";
import { getBmadAgentState } from "@/lib/bmad-agent";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { agentRouteRef } from "@/lib/utils";
import { agentDetailHref } from "@/pages/agent-detail-navigation";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

/** Show the saved role, its BMAD persona and the runtime that can load it. */
export function BmadAgentPanel({ agent, disabled = false }: { agent: Agent; disabled?: boolean }) {
    const { persona, status } = getBmadAgentState(agent);
    const id = useId();
    const queryClient = useQueryClient();
    const [role, setRole] = useState<AgentRole>(agent.role);
    useEffect(() => { setRole(agent.role); }, [agent.id, agent.role]);
    const save = useMutation({
        mutationFn: () => agentsApi.update(agent.id, { role }, agent.companyId),
        onSuccess: async () => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["agents", "detail"] }),
                queryClient.invalidateQueries({ queryKey: queryKeys.agents.list(agent.companyId) }),
                queryClient.invalidateQueries({ queryKey: queryKeys.agents.configRevisions(agent.id) }),
            ]);
        },
    });
    const selectedPersona = BMAD_ROLES.find(item => item.id === role);
    return <section aria-label="BMAD integration" className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="size-4 text-muted-foreground" aria-hidden/>
            <h2 className="text-sm font-semibold">BMAD-METHOD</h2>
            <Badge variant="outline">{status === "configured" ? "Configured for next run" : status === "unsupported" ? "Runtime not supported" : "No BMAD role assigned"}</Badge>
            <Button variant="outline" size="sm" asChild className="ml-auto"><Link to={agentDetailHref(agentRouteRef(agent), "skills")}>View role skills</Link></Button>
        </div>
        <div className="text-sm">
            <p>Saved role: <span className="font-medium">{AGENT_ROLE_LABELS[agent.role]}</span>{persona ? <> · Persona: <span className="font-medium">{persona.name}</span></> : null}</p>
            <p className="mt-1 text-muted-foreground">{status === "configured"
                ? "DeepSeek Harness will attach this persona and the BMAD method assets when this agent runs. This shows configuration, not a completed runtime check."
                : status === "unsupported"
                    ? "This role has a BMAD persona, but automatic persona and asset loading is currently integrated with DeepSeek Harness."
                    : "An agent name or custom title does not assign its BMAD role. Select a BMAD role below to configure the method."}</p>
        </div>
        <details className="border-t border-border pt-3" open={status === "unassigned" ? true : undefined}>
            <summary className="cursor-pointer text-sm font-medium">Role, persona &amp; method details</summary>
            <div className="mt-3 space-y-3">
                {persona && <div className="space-y-1 text-sm text-muted-foreground">
                    <p>{persona.whenToUse}</p>
                    <p>Persona file: <code className="text-foreground">.bmad-core/agents/{persona.id}.md</code></p>
                    <p>Method assets: agents, tasks, templates, checklists, data and workflows in <code>.bmad-core/</code>.</p>
                    <p>These are supplied at execution time; they are not separate installed Paperclip skills. Run logs report whether BMAD injection succeeded or was skipped.</p>
                </div>}
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                        <label htmlFor={id} className="block text-xs text-muted-foreground">Agent role</label>
                        <select id={id} value={role} disabled={disabled || save.isPending}
                            onChange={event => { const next = AGENT_ROLES.find(value => value === event.target.value); if (next) { setRole(next); save.reset(); } }}
                            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                            <optgroup label="BMAD-METHOD">{BMAD_ROLES.map(item => <option key={item.id} value={item.id}>{AGENT_ROLE_LABELS[item.id]} · {item.name}</option>)}</optgroup>
                            <optgroup label="Organization roles">{AGENT_ROLES.filter(value => !isBmadRole(value)).map(value => <option key={value} value={value}>{AGENT_ROLE_LABELS[value]}</option>)}</optgroup>
                        </select>
                    </div>
                    <Button disabled={disabled || save.isPending || role === agent.role} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save role"}</Button>
                </div>
                {role !== agent.role && <p className="text-xs text-muted-foreground">{selectedPersona ? `${selectedPersona.name}: ${selectedPersona.whenToUse}` : "This role does not attach a BMAD persona."} Save to apply to future runs.</p>}
                {disabled && <p className="text-xs text-muted-foreground">Save or discard other configuration changes before changing the role here.</p>}
                {save.isError && <p role="alert" className="text-sm text-destructive">{describeError(save.error).body}</p>}
            </div>
        </details>
    </section>;
}
