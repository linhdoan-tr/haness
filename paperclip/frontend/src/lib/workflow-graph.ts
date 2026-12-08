import type { WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeType } from "@paperclipai/shared";

export interface WorkflowNodeTypeMeta {
  type: WorkflowNodeType;
  label: string;
  description: string;
}

/** The palette of node types, mirroring the control-plane node library. */
export const WORKFLOW_NODE_TYPE_META: WorkflowNodeTypeMeta[] = [
  { type: "start", label: "Start", description: "Execution entry point" },
  { type: "agent", label: "Agent", description: "Dispatch to a runtime" },
  { type: "condition", label: "Condition", description: "Route by validated result" },
  { type: "parallel", label: "Parallel", description: "Fan out to branches" },
  { type: "join", label: "Join", description: "Wait for selected branches" },
  { type: "verification", label: "Verification", description: "Validate artifacts" },
  { type: "command", label: "Command", description: "Run an approved command" },
  { type: "approval", label: "Human Approval", description: "Pause for a decision" },
  { type: "integration", label: "Integration", description: "External system action" },
  { type: "subflow", label: "Sub-workflow", description: "Invoke a published version" },
  { type: "debate", label: "Debate", description: "Two roles argue to one decision" },
  { type: "end", label: "End", description: "Finish execution" },
];

const ROLE_STEP_NAMES: Record<string, string> = {
  BA: "Business Analysis",
  Architect: "Technical Design",
  DEV: "Implementation",
  QA: "Quality Assurance",
  Reviewer: "Code Review",
  Security: "Security Review",
  DBA: "Database Change",
  Writer: "Documentation",
  Investigator: "Investigation",
};

export function defaultStepName(role: string): string {
  return ROLE_STEP_NAMES[role] ?? `${role} Task`;
}

export function isDefaultStepName(name: string): boolean {
  return Object.values(ROLE_STEP_NAMES).includes(name);
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 9);
}

export function createNode(
  id: string,
  name: string,
  type: WorkflowNodeType,
  role: string,
  x: number,
  y: number,
): WorkflowNode {
  return {
    id,
    name,
    type,
    role,
    agentId: null,
    model: "",
    runtime: type === "agent" ? "DeepSeek Harness" : "",
    instructions: type === "agent" ? `Perform ${name.toLowerCase()} within the approved task scope.` : "",
    capabilities: role === "DEV" ? "Java, Spring Boot, Git write" : role === "QA" ? "Test execution, Git read" : "Repository read",
    inputs: "task.specification",
    outputs: type === "agent" ? `${id}_result` : "",
    assignment: "Dynamic capability matching",
    runtimes: ["Kiro", "Codex", "Claude Code", "Local Agent"],
    command: "",
    condition: type === "condition" ? "verification.passed == true" : "",
    debate: type === "debate" ? { opponentRole: "Architect", rounds: 2 } : undefined,
    timeout: 60,
    retries: 2,
    x,
    y,
  };
}

export function createEdge(from: string, to: string, label = ""): WorkflowEdge {
  return { id: uid(), from, to, label };
}

export interface DeclarationStep {
  role: string;
  name: string;
}

/** Build a linear graph (Start → steps… → optional Approval → End) from declared agent steps. */
export function linearGraph(steps: DeclarationStep[], requireApproval: boolean): WorkflowGraph {
  const spec: Array<{ name: string; type: WorkflowNodeType; role: string }> = [
    { name: "Start", type: "start", role: "" },
    ...steps.map(step => ({ name: step.name || defaultStepName(step.role), type: "agent" as WorkflowNodeType, role: step.role })),
    ...(requireApproval ? [{ name: "Human Approval", type: "approval" as WorkflowNodeType, role: "" }] : []),
    { name: "Complete", type: "end" as WorkflowNodeType, role: "" },
  ];
  const nodes = spec.map((item, index) => {
    const id = index === 0 ? "start" : index === spec.length - 1 ? "end" : `n${index}`;
    return createNode(id, item.name, item.type, item.role, 28 + (index % 4) * 220, 48 + Math.floor(index / 4) * 178);
  });
  const edges = nodes.slice(1).map((node, index) => createEdge(nodes[index]!.id, node.id));
  return { nodes, edges };
}

export interface GraphValidation {
  errors: string[];
  warnings: string[];
}

/** Static structural validation mirroring the control-plane prototype checks. */
export function validateGraph(graph: WorkflowGraph): GraphValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { nodes, edges } = graph;
  const ids = new Set(nodes.map(node => node.id));
  const starts = nodes.filter(node => node.type === "start");
  const ends = nodes.filter(node => node.type === "end");

  if (starts.length !== 1) errors.push("Exactly one Start node is required.");
  if (ends.length === 0) errors.push("At least one End node is required.");
  if (ids.size !== nodes.length) errors.push("Node IDs must be unique.");

  const adjacency = (id: string) => edges.filter(edge => edge.from === id).map(edge => edge.to);
  const reverse = (id: string) => edges.filter(edge => edge.to === id).map(edge => edge.from);
  const reach = (seed: string[], step: (id: string) => string[]) => {
    const seen = new Set<string>();
    const queue = [...seed];
    while (queue.length) {
      const current = queue.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      queue.push(...step(current));
    }
    return seen;
  };
  const forward = reach(starts.map(node => node.id), adjacency);
  const backward = reach(ends.map(node => node.id), reverse);

  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) errors.push("A connection references a missing node.");
    if (edge.from === edge.to) errors.push("Self connections are not supported.");
  }
  for (const node of nodes) {
    if (!node.name.trim()) errors.push(`${node.id}: node name required.`);
    if (!forward.has(node.id)) errors.push(`${node.name}: unreachable from Start.`);
    if (!backward.has(node.id)) errors.push(`${node.name}: no path to End.`);
    if (node.type === "start" && reverse(node.id).length) errors.push("Start cannot have incoming connections.");
    if (node.type === "end" && adjacency(node.id).length) errors.push("End cannot have outgoing connections.");
    if (node.type === "agent" && (!node.role || node.runtimes.length === 0 || !node.outputs.trim())) {
      errors.push(`${node.name}: role, runtime and output key required.`);
    }
    if (node.type === "command" && !node.command.trim()) errors.push(`${node.name}: command is required.`);
    if (node.type === "debate" && (!node.role?.trim() || !node.debate?.opponentRole?.trim())) {
      errors.push(`${node.name}: debate needs a primary role and an opponent role.`);
    }
    if (node.type === "condition") {
      const branches = edges.filter(edge => edge.from === node.id);
      if (branches.length < 2 || branches.some(edge => !edge.label.trim())) {
        errors.push(`${node.name}: at least two labeled branches required.`);
      }
    }
  }

  if (!nodes.some(node => node.type === "approval")) {
    warnings.push("No human approval node. Verify whether this workflow can produce a merge.");
  }
  if (nodes.some(node => ["parallel", "join", "subflow", "integration"].includes(node.type))) {
    warnings.push("Advanced node semantics require runtime validation.");
  }

  return { errors: [...new Set(errors)], warnings };
}

export function agentNodes(graph: WorkflowGraph): WorkflowNode[] {
  return graph.nodes.filter(node => node.type === "agent");
}

export function hasApproval(graph: WorkflowGraph): boolean {
  return graph.nodes.some(node => node.type === "approval");
}
