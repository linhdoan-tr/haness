import type { Agent } from "@paperclipai/shared";
import { getBmadAgentState } from "@/lib/bmad-agent";
import { Badge } from "./ui/badge";

export function BmadAgentBadge({ agent }: { agent: Pick<Agent, "role" | "adapterType"> }) {
    const { persona, status } = getBmadAgentState(agent);
    if (!persona) return null;
    const description = `${persona.title} · ${persona.name} · ${status === "configured" ? "Configured for DeepSeek Harness" : "Runtime does not load BMAD automatically"}`;
    return <Badge variant="outline" title={description} aria-label={`BMAD: ${description}`}>BMAD</Badge>;
}
