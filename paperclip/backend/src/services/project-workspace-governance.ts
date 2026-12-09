import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { projectWorkspaceChanges, projectWorkspaceProfiles, projectWorkspaceProfileVersions, projectWorkspaceSecurity, projectWorkspaces, type Db } from "@paperclipai/db";
import type { ProjectWorkspaceProfileConfig } from "@paperclipai/shared";
import { conflict, forbidden, notFound, unprocessable } from "../errors.js";
import type { AuthorizationActor } from "./authorization.js";
import { persistActivity, publishActivity } from "./activity-log.js";

export function canonicalWorkspaceJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalWorkspaceJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, v]) => `${JSON.stringify(key)}:${canonicalWorkspaceJson(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
export const canonicalWorkspaceHash = (value: unknown) => createHash("sha256").update(canonicalWorkspaceJson(value)).digest("hex");
export function workspaceActorKey(actor: AuthorizationActor) {
  if (actor.type === "board") {
    if (actor.userId) return `user:${actor.userId}`;
    if (actor.source === "local_implicit") return "local-board";
  }
  if (actor.type === "agent" && actor.agentId) return `agent:${actor.agentId}`;
  throw forbidden("An authenticated workspace actor is required");
}
export function assertWorkspaceReview(change: {requestedBy: string; configHash: string}, reviewer: string, hash: string, separation: boolean) {
  if (change.configHash !== hash) throw conflict("CONFIG_CHANGED: approval must reference the exact proposed configuration");
  if (separation && reviewer === change.requestedBy) throw forbidden("SELF_APPROVAL_DENIED: another authorized maintainer must review this change");
}
const scope = (companyId: string, projectId: string, profileId: string) => and(eq(projectWorkspaceProfiles.companyId, companyId), eq(projectWorkspaceProfiles.projectId, projectId), eq(projectWorkspaceProfiles.id, profileId));

/** Profiles and governance share one publish transaction; there is no second version pointer. */
export function projectWorkspaceGovernance(db: Db) {
  async function audit(tx: Db, companyId: string, projectId: string, actor: AuthorizationActor, action: string, details: Record<string, unknown>) {
    const key = workspaceActorKey(actor);
    return persistActivity(tx, {companyId, actorType: actor.type === "agent" ? "agent" : "user", actorId: key, agentId: actor.type === "agent" ? actor.agentId ?? null : null, action, entityType: "project", entityId: projectId, details});
  }
  return {
    async listChanges(companyId: string, projectId: string, profileId: string) {
      // Do not return the immutable proposal body in list responses.
      const rows = await db.select().from(projectWorkspaceChanges).where(and(eq(projectWorkspaceChanges.companyId, companyId), eq(projectWorkspaceChanges.projectId, projectId), eq(projectWorkspaceChanges.profileId, profileId))).orderBy(desc(projectWorkspaceChanges.createdAt)).limit(100);
      return rows.map(({config: _config, ...row}) => row);
    },
    async request(companyId: string, projectId: string, profileId: string, actor: AuthorizationActor, input: {expectedDraftRevision: number; reason: string}) {
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [profile] = await tx.select().from(projectWorkspaceProfiles).where(scope(companyId, projectId, profileId)).for("update");
        if (!profile) throw notFound("Workspace profile not found");
        if (!profile.draftConfig || profile.draftRevision !== input.expectedDraftRevision) throw conflict("DRAFT_CHANGED: reload the current draft before requesting review");
        const [change] = await tx.insert(projectWorkspaceChanges).values({companyId, projectId, profileId, draftRevision: profile.draftRevision, baseVersion: profile.currentPublishedVersion, configHash: canonicalWorkspaceHash(profile.draftConfig), config: profile.draftConfig, requestedBy: workspaceActorKey(actor), reason: input.reason}).returning();
        const {publication} = await audit(tx, companyId, projectId, actor, "project.workspace_change_requested", {changeId: change.id, profileId, configHash: change.configHash, draftRevision: profile.draftRevision});
        return {change, publication};
      });
      publishActivity(result.publication);
      const {config: _config, ...change} = result.change;
      return change;
    },
    async review(companyId: string, projectId: string, changeId: string, actor: AuthorizationActor, input: {decision: "approved" | "rejected"; configHash: string; reason: string}) {
      if (actor.type !== "board") throw forbidden("Only human maintainers can review workspace configuration");
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [change] = await tx.select().from(projectWorkspaceChanges).where(and(eq(projectWorkspaceChanges.id, changeId), eq(projectWorkspaceChanges.companyId, companyId), eq(projectWorkspaceChanges.projectId, projectId))).for("update");
        if (!change) throw notFound("Workspace change request not found");
        if (change.status !== "pending") throw conflict("CHANGE_ALREADY_REVIEWED");
        const [profile] = await tx.select().from(projectWorkspaceProfiles).where(scope(companyId, projectId, change.profileId)).for("update");
        if (!profile?.draftConfig || profile.draftRevision !== change.draftRevision || canonicalWorkspaceHash(profile.draftConfig) !== change.configHash || profile.currentPublishedVersion !== change.baseVersion) throw conflict("DRAFT_CHANGED: this review request is stale");
        const [current] = profile.currentPublishedVersion ? await tx.select().from(projectWorkspaceProfileVersions).where(and(eq(projectWorkspaceProfileVersions.companyId, companyId), eq(projectWorkspaceProfileVersions.profileId, profile.id), eq(projectWorkspaceProfileVersions.version, profile.currentPublishedVersion))) : [];
        const separation = current?.config.hub?.separationOfDuties === true || change.config.hub?.separationOfDuties !== false;
        assertWorkspaceReview(change, workspaceActorKey(actor), input.configHash, input.decision === "approved" && separation);
        const [reviewed] = await tx.update(projectWorkspaceChanges).set({status: input.decision, reviewedBy: workspaceActorKey(actor), reviewReason: input.reason, reviewedAt: new Date()}).where(eq(projectWorkspaceChanges.id, change.id)).returning();
        const {publication} = await audit(tx, companyId, projectId, actor, "project.workspace_change_reviewed", {changeId, decision: input.decision, configHash: change.configHash, reason: input.reason});
        return {reviewed, publication};
      });
      publishActivity(result.publication);
      const {config: _config, ...reviewed} = result.reviewed;
      return reviewed;
    },
    async publish(companyId: string, projectId: string, profileId: string, actor: AuthorizationActor, input: {expectedDraftRevision: number; changeSummary?: string | null; changeRequestId?: string}) {
      if (actor.type !== "board") throw forbidden("Only humans can publish workspace versions");
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [profile] = await tx.select().from(projectWorkspaceProfiles).where(scope(companyId, projectId, profileId)).for("update");
        if (!profile) throw notFound("Workspace profile not found");
        if (!profile.draftConfig || profile.draftRevision !== input.expectedDraftRevision) throw conflict("DRAFT_CHANGED: the draft changed or has already been published");
        const config = profile.draftConfig;
        const [current] = profile.currentPublishedVersion ? await tx.select().from(projectWorkspaceProfileVersions).where(and(eq(projectWorkspaceProfileVersions.companyId, companyId), eq(projectWorkspaceProfileVersions.profileId, profileId), eq(projectWorkspaceProfileVersions.version, profile.currentPublishedVersion))) : [];
        if (config.hub || current?.config.hub || input.changeRequestId) {
          const [change] = input.changeRequestId ? await tx.select().from(projectWorkspaceChanges).where(and(eq(projectWorkspaceChanges.id, input.changeRequestId), eq(projectWorkspaceChanges.companyId, companyId), eq(projectWorkspaceChanges.projectId, projectId), eq(projectWorkspaceChanges.profileId, profileId))).for("update") : [];
          if (!change || change.status !== "approved" || change.configHash !== canonicalWorkspaceHash(config) || change.draftRevision !== profile.draftRevision || change.baseVersion !== profile.currentPublishedVersion) throw conflict("APPROVED_CHANGE_REQUIRED: approve the exact current draft before publishing");
          await tx.update(projectWorkspaceChanges).set({status: "published"}).where(eq(projectWorkspaceChanges.id, change.id));
        }
        const ids = config.repositoryWorkspaceIds;
        const repositories = ids.length ? await tx.select({id: projectWorkspaces.id}).from(projectWorkspaces).where(and(eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId), inArray(projectWorkspaces.id, ids))) : [];
        if (new Set(ids).size !== repositories.length || config.hub?.resources.some(resource => resource.repositoryWorkspaceId && !ids.includes(resource.repositoryWorkspaceId))) throw unprocessable("A repository binding is outside this project's profile scope");
        const next = (profile.currentPublishedVersion ?? 0) + 1;
        const [version] = await tx.insert(projectWorkspaceProfileVersions).values({companyId, projectId, profileId, version: next, config, changeSummary: input.changeSummary ?? null, publishedByType: "user", publishedById: workspaceActorKey(actor)}).returning();
        await tx.update(projectWorkspaceProfiles).set({currentPublishedVersion: next, draftConfig: null, draftRevision: profile.draftRevision + 1, draftBaseVersion: next, updatedAt: new Date()}).where(scope(companyId, projectId, profileId));
        const {publication} = await audit(tx, companyId, projectId, actor, "project.workspace_profile_published", {profileId, version: next, configHash: canonicalWorkspaceHash(config), changeRequestId: input.changeRequestId ?? null});
        return {version, publication};
      });
      publishActivity(result.publication);
      return result.version;
    },
    async rollbackDraft(companyId: string, projectId: string, profileId: string, actor: AuthorizationActor, input: {versionId: string; expectedDraftRevision: number; reason: string}) {
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [profile] = await tx.select().from(projectWorkspaceProfiles).where(scope(companyId, projectId, profileId)).for("update");
        const [version] = await tx.select().from(projectWorkspaceProfileVersions).where(and(eq(projectWorkspaceProfileVersions.id, input.versionId), eq(projectWorkspaceProfileVersions.companyId, companyId), eq(projectWorkspaceProfileVersions.projectId, projectId), eq(projectWorkspaceProfileVersions.profileId, profileId)));
        if (!profile || !version) throw notFound("Workspace profile version not found");
        if (profile.draftRevision !== input.expectedDraftRevision) throw conflict("DRAFT_CHANGED: reload before preparing rollback");
        if (profile.draftConfig) throw conflict("DRAFT_EXISTS: save or publish the existing proposal before preparing rollback");
        const [updated] = await tx.update(projectWorkspaceProfiles).set({draftConfig: version.config, draftRevision: profile.draftRevision + 1, draftBaseVersion: profile.currentPublishedVersion, updatedAt: new Date()}).where(scope(companyId, projectId, profileId)).returning();
        const {publication} = await audit(tx, companyId, projectId, actor, "project.workspace_rollback_drafted", {profileId, fromVersion: version.version, reason: input.reason});
        return {updated, publication};
      });
      publishActivity(result.publication);
      return result.updated;
    },
    async revoke(companyId: string, projectId: string, actor: AuthorizationActor, input: {versionId: string; reason: string}) {
      if (actor.type !== "board") throw forbidden("Only human administrators can revoke a workspace version");
      const result = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const [version] = await tx.select({id: projectWorkspaceProfileVersions.id}).from(projectWorkspaceProfileVersions).where(and(eq(projectWorkspaceProfileVersions.companyId, companyId), eq(projectWorkspaceProfileVersions.projectId, projectId), eq(projectWorkspaceProfileVersions.id, input.versionId)));
        if (!version) throw notFound("Workspace version not found");
        await tx.insert(projectWorkspaceSecurity).values({companyId, projectId}).onConflictDoNothing();
        const [state] = await tx.select().from(projectWorkspaceSecurity).where(and(eq(projectWorkspaceSecurity.companyId, companyId), eq(projectWorkspaceSecurity.projectId, projectId))).for("update");
        if (state.revokedVersionIds.includes(input.versionId)) return {state, publication: null};
        const [updated] = await tx.update(projectWorkspaceSecurity).set({authEpoch: sql`${projectWorkspaceSecurity.authEpoch} + 1`, revokedVersionIds: [...state.revokedVersionIds, input.versionId], updatedAt: new Date()}).where(eq(projectWorkspaceSecurity.projectId, projectId)).returning();
        const {publication} = await audit(tx, companyId, projectId, actor, "project.workspace_version_revoked", {versionId: input.versionId, reason: input.reason, authEpoch: updated.authEpoch});
        return {state: updated, publication};
      });
      if (result.publication) publishActivity(result.publication);
      return result.state;
    },
  };
}
