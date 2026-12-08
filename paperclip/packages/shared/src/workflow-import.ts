import { z } from "zod";
import { createWorkflowDefinitionSchema, WORKFLOW_EXECUTABLE_RUNTIMES, type WorkflowGraph } from "./workflow-definitions.js";

/** Portable imports contain no company-specific agent or subflow identities. */
export function workflowImportGraphErrors(graph: WorkflowGraph): string[] {
  const errors: string[] = [];
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (nodes.size !== graph.nodes.length) errors.push("Node IDs must be unique.");
  if (new Set(graph.edges.map(edge => edge.id)).size !== graph.edges.length) errors.push("Edge IDs must be unique.");
  const starts = graph.nodes.filter(node => node.type === "start");
  const ends = graph.nodes.filter(node => node.type === "end");
  if (starts.length !== 1 || ends.length !== 1) errors.push("A portable workflow requires one Start and one End node.");
  if (!graph.nodes.some(node => ["agent", "command", "integration"].includes(node.type))) errors.push("An executable step is required.");
  for (const edge of graph.edges) if (!nodes.has(edge.from) || !nodes.has(edge.to)) errors.push(`Unknown edge endpoint: ${edge.id}`);
  for (const node of graph.nodes) {
    const outgoing = graph.edges.filter(edge => edge.from === node.id);
    const incoming = graph.edges.filter(edge => edge.to === node.id);
    if (node.agentId) errors.push(`Remove company-specific agentId from ${node.name}; use role bindings during import.`);
    if (node.type === "subflow" || node.subflowId) errors.push("Expand subflows before exporting a portable workflow.");
    if (node.runtime && !(WORKFLOW_EXECUTABLE_RUNTIMES as readonly string[]).includes(node.runtime)) errors.push(`Unsupported runtime: ${node.runtime}`);
    if (["agent", "verification", "debate"].includes(node.type) && !node.role) errors.push(`Role required: ${node.name}`);
    if (node.type === "start" && incoming.length) errors.push("Start cannot have incoming edges.");
    if (node.type === "end" && outgoing.length) errors.push("End cannot have outgoing edges.");
    if (node.type !== "end" && !outgoing.length) errors.push(`Node has no successor: ${node.name}`);
    if (node.type === "condition" && (outgoing.length < 2 || outgoing.some(edge => !edge.label.trim()) || new Set(outgoing.map(edge => edge.label.trim())).size !== outgoing.length)) errors.push(`Condition needs distinct non-empty branch labels: ${node.name}`);
    if (node.type === "join" && incoming.length < 2) errors.push(`Join requires multiple inputs: ${node.name}`);
    if (node.type === "command" && !node.command.trim()) errors.push(`Command is empty: ${node.name}`);
    if (node.type === "integration" && !node.integration && !node.command.trim()) errors.push(`Integration has no endpoint or command: ${node.name}`);
    if (node.type === "debate" && !node.debate?.opponentRole.trim()) errors.push(`Debate opponent is required: ${node.name}`);
  }
  const walk = (origin: string, reverse: boolean) => {
    const seen = new Set<string>(); const pending = [origin];
    while (pending.length) { const id = pending.pop()!; if (seen.has(id)) continue; seen.add(id); for (const edge of graph.edges) if ((reverse ? edge.to : edge.from) === id) pending.push(reverse ? edge.from : edge.to); }
    return seen;
  };
  if (starts.length === 1 && ends.length === 1 && (walk(starts[0]!.id, false).size !== nodes.size || walk(ends[0]!.id, true).size !== nodes.size)) errors.push("Every node must be reachable from Start and lead to End.");
  const degrees = new Map(graph.nodes.map(node => [node.id, graph.edges.filter(edge => edge.to === node.id).length]));
  const queue = [...degrees].filter(([, count]) => count === 0).map(([id]) => id); let visited = 0;
  while (queue.length) { const id = queue.pop()!; visited++; for (const edge of graph.edges.filter(edge => edge.from === id)) { const count = (degrees.get(edge.to) ?? 0) - 1; degrees.set(edge.to, count); if (count === 0) queue.push(edge.to); } }
  if (visited !== nodes.size) errors.push("Portable workflows must be acyclic; create a new run for rework.");
  return [...new Set(errors)];
}

export const workflowImportEntrySchema = createWorkflowDefinitionSchema.extend({ key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/) }).superRefine((entry, ctx) => {
  for (const message of workflowImportGraphErrors(entry.graph)) ctx.addIssue({ code: "custom", path: ["graph"], message });
});
export const workflowImportBundleSchema = z.object({
  format: z.literal("paperclip-workflows"),
  version: z.literal(1),
  workflows: z.array(workflowImportEntrySchema).min(1).max(30),
}).strict().superRefine((bundle, ctx) => {
  if (new TextEncoder().encode(JSON.stringify(bundle)).byteLength > 1024 * 1024) ctx.addIssue({ code: "custom", message: "Workflow bundle exceeds 1 MiB." });
  if (new Set(bundle.workflows.map(workflow => workflow.key)).size !== bundle.workflows.length) ctx.addIssue({ code: "custom", message: "Workflow keys must be unique." });
  if (new Set(bundle.workflows.map(workflow => workflow.name.toLowerCase())).size !== bundle.workflows.length) ctx.addIssue({ code: "custom", message: "Workflow names must be unique." });
});
export const importWorkflowsSchema = z.object({
  bundle: workflowImportBundleSchema,
  bindings: z.record(z.string().min(1).max(64), z.string().uuid()).default({}),
}).strict();
export type WorkflowImportBundle = z.infer<typeof workflowImportBundleSchema>;
export type ImportWorkflowsInput = z.infer<typeof importWorkflowsSchema>;
