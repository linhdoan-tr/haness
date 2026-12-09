import { describe, expect, it } from "vitest";
import { projectWorkspaceHubConfigSchema } from "@paperclipai/shared";
import { canonicalWorkspaceHash, assertWorkspaceReview, workspaceActorKey } from "./project-workspace-governance.js";

describe("workspace governance boundaries", () => {
  it("binds approval to the exact configuration, independent of object key order", () => {
    expect(canonicalWorkspaceHash({b: 2, a: {d: 4, c: 3}})).toBe(canonicalWorkspaceHash({a: {c: 3, d: 4}, b: 2}));
    expect(canonicalWorkspaceHash({repositories: ["a", "b"]})).not.toBe(canonicalWorkspaceHash({repositories: ["b", "a"]}));
    expect(() => assertWorkspaceReview({requestedBy: "user:author", configHash: "old"}, "user:reviewer", "new", true)).toThrow("CONFIG_CHANGED");
  });
  it("does not let the author approve their own governed configuration", () => {
    expect(() => assertWorkspaceReview({requestedBy: "user:author", configHash: "hash"}, "user:author", "hash", true)).toThrow("SELF_APPROVAL_DENIED");
    expect(() => assertWorkspaceReview({requestedBy: "user:author", configHash: "hash"}, "user:reviewer", "hash", true)).not.toThrow();
    expect(() => workspaceActorKey({type: "none"})).toThrow();
  });
  it("rejects traversal and ambiguous resource identities before persistence", () => {
    const resource = {id: "api", name: "API", kind: "repository", paths: ["../secrets"]};
    expect(projectWorkspaceHubConfigSchema.safeParse({schemaVersion: "hub.workspace/v1", resources: [resource]}).success).toBe(false);
    expect(projectWorkspaceHubConfigSchema.safeParse({schemaVersion: "hub.workspace/v1", resources: [{...resource, paths: ["src"]}, {...resource, paths: []}]}).success).toBe(false);
  });
});
