import bmadManifestJson from "../generated/bmad.json" with { type: "json" };
import type { BmadFile, BmadManifest, BmadRole } from "./types.js";

export type { BmadFile, BmadManifest, BmadRole, BmadRoleId } from "./types.js";
export { BMAD_ROLE_IDS } from "./types.js";

/**
 * Vendored BMAD-METHOD (v4) catalog.
 *
 * Hard-codes the 10 canonical BMAD agents as fixed roles. An agent whose
 * `role` matches one of these gets the BMAD persona injected and the full
 * `.bmad-core` asset bundle materialized into its execution workspace, so the
 * dsh harness carries BMAD along at run time.
 */
export const bmadManifest = bmadManifestJson as BmadManifest;

/** All BMAD roles, in canonical presentation order. */
export const bmadRoles: BmadRole[] = bmadManifest.roles;

const byId = new Map<string, BmadRole>(bmadRoles.map((r) => [r.id, r]));

/** True if the given agent role id is a hard-coded BMAD role. */
export function isBmadRole(roleId: string | null | undefined): boolean {
  return !!roleId && byId.has(roleId);
}

/** The BMAD role for an id, or null for a non-BMAD role (e.g. "general"). */
export function getBmadRole(roleId: string | null | undefined): BmadRole | null {
  if (!roleId) return null;
  return byId.get(roleId) ?? null;
}

/** The full persona markdown for a BMAD role, or null. */
export function getBmadPersona(roleId: string | null | undefined): string | null {
  return getBmadRole(roleId)?.persona ?? null;
}

/**
 * The complete set of BMAD core files to materialize into an execution
 * workspace (keyed by workspace-relative path, e.g. ".bmad-core/...").
 * The same bundle is written for every BMAD role so inter-agent dependency
 * references resolve during a run.
 */
export function getBmadWorkspaceFiles(): BmadFile[] {
  return bmadManifest.files;
}
