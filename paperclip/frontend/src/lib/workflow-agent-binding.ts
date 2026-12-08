import type { Agent } from "@paperclipai/shared";

/** Suggest only one healthy imported DSH agent with an explicit workflow-role marker. */
export function suggestWorkflowAgentBinding(role: string, agents: Array<Pick<Agent, "id" | "metadata" | "adapterType" | "status">>): string {
    const matches = agents.filter(agent => {
        const marker = agent.metadata?.agentImport;
        return agent.adapterType === "deepseek_harness" && ["idle", "active", "running"].includes(agent.status)
            && marker !== null && typeof marker === "object" && "workflowRole" in marker && marker.workflowRole === role;
    });
    return matches.length === 1 ? matches[0]!.id : "";
}
