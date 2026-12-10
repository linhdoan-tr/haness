import { z } from "zod";

export const workspaceResourceKinds = ["repository", "component", "source", "instruction", "environment", "skill", "quality", "policy", "specification"] as const;
const relativePath = z.string().trim().min(1).max(500).refine(value => !value.includes("\\") && !value.startsWith("/") && !value.includes(":") && value.split("/").every(segment => segment !== ".." && segment !== "." && segment !== ""), "Use a relative path without traversal");
export const workspaceResourceSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  kind: z.enum(workspaceResourceKinds),
  name: z.string().trim().min(1).max(160),
  owner: z.string().trim().max(160).default(""),
  description: z.string().max(2000).default(""),
  reference: z.string().trim().max(1000).default(""),
  revision: z.string().trim().max(160).default(""),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  content: z.string().max(20000).default(""),
  classification: z.enum(["public", "internal", "restricted"]).default("internal"),
  selection: z.enum(["default", "on_demand", "excluded"]).default("default"),
  roles: z.array(z.enum(["analyst", "architect", "developer", "qa", "reviewer"])).max(5).default([]),
  mandatory: z.boolean().default(false),
  status: z.enum(["unverified", "verified", "disabled"]).default("unverified"),
  verifiedAt: z.string().datetime().nullable().default(null),
  expiresAt: z.string().datetime().nullable().default(null),
  repositoryWorkspaceId: z.string().uuid().optional(),
  access: z.enum(["editable", "reference", "conditional", "excluded"]).default("reference"),
  paths: z.array(relativePath).max(100).default([]),
  dependencies: z.array(z.string().max(80)).max(50).default([]),
}).strict();

export const projectWorkspaceHubConfigSchema = z.object({
  schemaVersion: z.literal("hub.workspace/v1"),
  resources: z.array(workspaceResourceSchema).max(200).default([]),
  tokenBudget: z.number().int().min(500).max(128000).default(24000),
  separationOfDuties: z.boolean().default(true),
  risk: z.enum(["standard", "high"]).default("standard"),
}).strict().superRefine((config, ctx) => {
  const ids = new Set<string>();
  config.resources.forEach((resource, index) => {
    if (ids.has(resource.id)) ctx.addIssue({code: "custom", path: ["resources", index, "id"], message: "Resource IDs must be unique"});
    ids.add(resource.id);
    if (resource.mandatory && resource.selection === "excluded") ctx.addIssue({code: "custom", path: ["resources", index], message: "Mandatory resources cannot be excluded"});
  });
  config.resources.forEach((resource, index) => {
    if (resource.dependencies.some(id => !ids.has(id) || id === resource.id)) ctx.addIssue({code: "custom", path: ["resources", index, "dependencies"], message: "Dependencies must reference other resources in this profile"});
  });
});

export type WorkspaceResource = z.infer<typeof workspaceResourceSchema>;
export type ProjectWorkspaceHubConfig = z.infer<typeof projectWorkspaceHubConfigSchema>;
export type WorkspaceContextRole = "analyst" | "architect" | "developer" | "qa" | "reviewer";
export interface WorkspaceCapability { id: string; status: "supported" | "unsupported" | "unverified"; evidence: string }
export interface WorkspaceChangeRequest {
  id: string; companyId: string; projectId: string; profileId: string;
  draftRevision: number; baseVersion: number | null; configHash: string;
  status: "pending" | "approved" | "rejected" | "published";
  requestedBy: string; reviewedBy: string | null; reason: string; reviewReason: string | null;
  createdAt: string; reviewedAt: string | null;
}
export interface WorkspaceContextManifest {
  schemaVersion: "hub.context/v1";
  companyId: string; projectId: string; profileId: string; versionId: string; version: number;
  role: WorkspaceContextRole; authEpoch: number; taskId: string | null; taskHash: string | null; workflowHash?: string | null;
  repositories: Array<{id: string; name: string; commit: string | null; directoryHash: string | null; reproducible: boolean}>;
  resources: Array<{id: string; kind: WorkspaceResource["kind"]; name: string; reference: string; revision: string; digest?: string; selection: "included" | "on_demand" | "excluded"; reason: string; content?: string}>;
  instructions: string; tokenBudget: number; estimatedTokens: number;
  blockers: Array<{code: string; message: string}>; warnings: string[];
}
export interface WorkspaceContextPreview {
  id: string; hash: string; authEpoch: number; expiresAt: string; manifest: WorkspaceContextManifest;
}
export const workspaceContextPreviewSchema = z.object({
  versionId: z.string().uuid(), repositoryWorkspaceId: z.string().uuid().optional(), taskId: z.string().uuid().optional(),
  role: z.enum(["analyst", "architect", "developer", "qa", "reviewer"]).default("developer"),
}).strict();
export const workspaceChangeRequestSchema = z.object({expectedDraftRevision: z.number().int().min(1), reason: z.string().trim().min(1).max(2000)}).strict();
export const workspaceReviewSchema = z.object({decision: z.enum(["approved", "rejected"]), configHash: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().trim().min(1).max(2000)}).strict();
export const workspaceRollbackSchema = z.object({versionId: z.string().uuid(), expectedDraftRevision: z.number().int().min(1), reason: z.string().trim().min(1).max(2000)}).strict();
export const workspaceRevocationSchema = z.object({versionId: z.string().uuid(), reason: z.string().trim().min(1).max(2000)}).strict();

export const workspaceExecutionReviewSchema = z.object({evidenceHash:z.string().regex(/^[a-f0-9]{64}$/),reason:z.string().trim().min(1).max(2000)}).strict();
