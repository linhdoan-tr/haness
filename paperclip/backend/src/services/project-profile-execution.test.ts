import { describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import { startAgentTaskRunSchema } from "@paperclipai/shared";
import { freezeProfileExecution, profileExecutionBrief, resolveProfileExecution } from "./project-profile-execution.js";

const { decide } = vi.hoisted(() => ({ decide: vi.fn() }));
vi.mock("./access.js", () => ({ accessService: () => ({ decide }) }));

const config = { name: "Backend", taskType: "development" as const, description: null, repositoryWorkspaceIds: ["repo-a", "repo-b"], contextInstructions: "Use internal API conventions." };
const version = { id: "version-1", profileId: "profile-1", version: 1, config };
const repositories = [{ id: "repo-a", name: "API", cwd: "C:/api", repoUrl: null }, { id: "repo-b", name: "UI", cwd: "C:/ui", repoUrl: null }];

describe("published profile execution", () => {
  it("freezes configuration and selects only an explicitly scoped directory", () => {
    const frozen = freezeProfileExecution(version, repositories, "repo-b");
    expect(frozen.source.id).toBe("repo-b");
    expect(frozen.profile.config).toEqual(config);
    expect(frozen.profile.sha256).toMatch(/^[a-f0-9]{64}$/);
    version.config.contextInstructions = "Later draft";
    expect(frozen.profile.config.contextInstructions).toBe("Use internal API conventions.");
    version.config.contextInstructions = "Use internal API conventions.";
    expect(profileExecutionBrief(frozen.profile)).toContain("Use internal API conventions.");
  });
  it("refuses ambiguous, out-of-scope, missing and non-local sources", () => {
    expect(() => freezeProfileExecution(version, repositories)).toThrow("Select a repository");
    expect(() => freezeProfileExecution(version, repositories, "foreign")).toThrow("outside");
    expect(() => freezeProfileExecution(version, repositories.slice(0, 1), "repo-a")).toThrow("unavailable");
    expect(() => freezeProfileExecution(version, repositories.map(r => ({ ...r, cwd: null })), "repo-a")).toThrow("local directory");
  });
  it("selects the sole repository and keeps legacy execution unchanged", () => {
    const single = { ...version, config: { ...config, repositoryWorkspaceIds: ["repo-a"] } };
    expect(freezeProfileExecution(single, repositories.slice(0, 1)).source.id).toBe("repo-a");
    expect(profileExecutionBrief(undefined)).toBe("");
    expect(() => freezeProfileExecution({ ...single, config: { ...config, repositoryWorkspaceIds: [] } }, [])).toThrow("repository");
  });
  it("requires project access before reading a published baseline", async () => {
    const db = { select: vi.fn() } as unknown as Db;
    decide.mockResolvedValueOnce({ allowed: false });
    await expect(resolveProfileExecution(db, "company", { type: "board", userId: "reader", source: "session" }, "project", { workspaceProfileVersionId: "version" })).rejects.toMatchObject({ status: 404 });
    expect(db.select).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ action: "project:read", resource: { type: "project", companyId: "company", projectId: "project" } }));
  });
  it("rejects unpublished or foreign versions and preserves no-profile starts", async () => {
    const db = { select: () => ({ from: () => ({ where: async () => [] }) }) } as unknown as Db;
    decide.mockResolvedValueOnce({ allowed: true });
    await expect(resolveProfileExecution(db, "company", { type: "none" }, "project", { workspaceProfileVersionId: "missing" })).rejects.toMatchObject({ status: 404 });
    await expect(resolveProfileExecution(db, "company", { type: "none" }, null, {})).resolves.toBeNull();
    await expect(resolveProfileExecution(db, "company", { type: "none" }, null, { workspaceProfileVersionId: "v" })).rejects.toMatchObject({ status: 400 });
    expect(startAgentTaskRunSchema.safeParse({ repositoryWorkspaceId: "11111111-1111-4111-8111-111111111111" }).success).toBe(false);
    expect(startAgentTaskRunSchema.parse({})).toEqual({});
  });
});
