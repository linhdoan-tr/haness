import type { AgentTaskStatus } from "@paperclipai/shared";

export { WORKFLOW_TASK_TYPES as AGENT_TASK_TYPES } from "@paperclipai/shared";

export const AGENT_TASK_DELIVERABLES = [
  "Source code",
  "Unit tests",
  "Integration tests",
  "API specification",
  "Test report",
  "Merge request",
  "Implementation summary",
  "Analysis report",
  "Technical design",
];

export const AGENT_TASK_STATUS_LABEL: Record<AgentTaskStatus, string> = {
  draft: "Draft",
  spec_review: "Spec Review",
  ready: "Ready",
  running: "Running",
  needs_input: "Needs Input",
  needs_review: "Needs Review",
  blocked: "Blocked",
  completed: "Completed",
  cancelled: "Cancelled",
};

export function agentTaskStatusVariant(status: AgentTaskStatus): "default" | "secondary" | "outline" | "destructive" {
  if (status === "completed" || status === "ready") return "default";
  if (status === "running" || status === "spec_review") return "secondary";
  if (status === "blocked") return "destructive";
  return "outline";
}

/** Specification fields that gate editing: a task is editable while it is still being prepared. */
export function agentTaskEditable(status: AgentTaskStatus): boolean {
  return status === "draft" || status === "needs_input" || status === "spec_review";
}
