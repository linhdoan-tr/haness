import { z } from "zod";
import { AGENT_ROLES } from "./constants.js";

/** Portable DSH agent definitions contain instructions and no host/account identity. */
export const agentImportEntrySchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  name: z.string().trim().min(1).max(150),
  workflowRole: z.string().trim().min(1).max(64),
  role: z.enum(AGENT_ROLES),
  title: z.string().trim().min(1).max(200),
  capabilities: z.string().trim().min(1).max(4000),
  instructions: z.string().trim().min(1).max(20000),
  adapterType: z.literal("deepseek_harness"),
  adapterConfig: z.object({
    model: z.string().trim().min(1).max(120).optional(),
    json: z.literal(true).default(true),
    timeoutSec: z.number().int().min(60).max(7200).default(3600),
    knowledge: z.boolean().default(false),
  }).strict(),
}).strict();
export const agentImportBundleSchema = z.object({
  format: z.literal("paperclip-agents"),
  version: z.literal(1),
  agents: z.array(agentImportEntrySchema).min(1).max(30),
}).strict().superRefine((bundle, ctx) => {
  if (new Set(bundle.agents.map(agent => agent.key)).size !== bundle.agents.length) ctx.addIssue({ code: "custom", message: "Agent keys must be unique." });
  if (new Set(bundle.agents.map(agent => agent.name.toLowerCase())).size !== bundle.agents.length) ctx.addIssue({ code: "custom", message: "Agent names must be unique." });
  if (new TextEncoder().encode(JSON.stringify(bundle)).byteLength > 1024 * 1024) ctx.addIssue({ code: "custom", message: "Agent bundle exceeds 1 MiB." });
});
export type AgentImportBundle = z.infer<typeof agentImportBundleSchema>;
export type AgentImportEntry = z.infer<typeof agentImportEntrySchema>;

/** Use the regular hire API so permissions, approval policy and lifecycle remain authoritative. */
export function agentImportHirePayload(entry: AgentImportEntry, options: { reportsTo?: string; gatewayBaseUrl?: string; model?: string } = {}) {
  return {
    name: entry.name, role: entry.role, title: entry.title, capabilities: entry.capabilities,
    adapterType: entry.adapterType,
    adapterConfig: { ...entry.adapterConfig, ...(options.gatewayBaseUrl ? { gatewayBaseUrl: options.gatewayBaseUrl } : {}), ...(options.model ? { model: options.model } : {}) },
    instructionsBundle: { entryFile: "AGENTS.md", files: { "AGENTS.md": entry.instructions } },
    runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true, skipTimerWhenNoActionableWork: true, cooldownSec: 10, maxConcurrentRuns: 1 } },
    permissions: { canCreateAgents: false, canCreateSkills: false, canAssignTasks: false },
    metadata: { agentImport: { format: "paperclip-agents", version: 1, key: entry.key, workflowRole: entry.workflowRole } },
    ...(options.reportsTo ? { reportsTo: options.reportsTo } : {}),
  };
}
