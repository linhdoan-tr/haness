import { BMAD_ROLES, type Agent } from "@paperclipai/shared";

/** Describe configured BMAD behavior, without claiming that a run loaded it. */
export function getBmadAgentState(agent: Pick<Agent, "role" | "adapterType">) {
    const persona = BMAD_ROLES.find(role => role.id === agent.role) ?? null;
    const status = !persona ? "unassigned" : agent.adapterType === "deepseek_harness" ? "configured" : "unsupported";
    return { persona, status } as const;
}
