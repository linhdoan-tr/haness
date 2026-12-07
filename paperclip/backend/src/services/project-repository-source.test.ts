import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import { attachDirectProjectRepositories, inspectProjectRepository, repositoryTokenBindingMatches } from "./project-repository-source.js";

const persistence = vi.hoisted(() => ({ createWorkspace: vi.fn(), updateWorkspace: vi.fn(), createSecret: vi.fn() }));
vi.mock("./projects.js", () => ({ projectService: () => persistence }));
vi.mock("./secrets.js", () => ({ secretService: () => ({ create: persistence.createSecret }) }));

describe("direct GitHub repository setup", () => {
  beforeEach(() => vi.clearAllMocks());
  it("discovers a public repo and its default branch without credentials", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ full_name: "owner/repo", private: false, default_branch: "develop" }))
      .mockResolvedValueOnce(Response.json([{ name: "develop" }, { name: "release/v1" }]));
    const result = await inspectProjectRepository({ url: "https://github.com/owner/repo.git" }, fetcher);
    expect(result).toEqual({ url: "https://github.com/owner/repo", fullName: "owner/repo", private: false, defaultBranch: "develop", branches: ["develop", "release/v1"] });
    expect(fetcher.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("uses a private token only to check repository access when a branch is supplied", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ full_name: "owner/repo", private: true, default_branch: "main" }))
      .mockResolvedValueOnce(Response.json({ name: "release/v1" }));
    const result = await inspectProjectRepository({ url: "https://github.com/owner/repo", accessToken: "private-token", baseBranch: "release/v1" }, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe("Bearer private-token");
    expect(JSON.stringify(result)).not.toContain("private-token");
  });

  it("does not echo a provider error or token when access fails", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("sensitive upstream body", { status: 404 }));
    await expect(inspectProjectRepository({ url: "https://github.com/owner/repo", accessToken: "private-token" }, fetcher))
      .rejects.toThrow("Repository not found or access denied");
  });

  it("rejects credential-bearing URLs before making a request", async () => {
    const fetcher = vi.fn();
    await expect(inspectProjectRepository({ url: "https://token@github.com/owner/repo" }, fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("accepts a base branch that does not exist yet without checking it on GitHub", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ full_name: "owner/repo", private: false, default_branch: "main" }))
      .mockResolvedValueOnce(new Response("not found", { status: 404 }));
    const result = await inspectProjectRepository({ url: "https://github.com/owner/repo", baseBranch: "missing" }, fetcher);
    expect(result.url).toBe("https://github.com/owner/repo");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("accepts an empty repository without a default branch or any remote branches", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ full_name: "owner/repo", private: false, default_branch: null }))
      .mockResolvedValueOnce(new Response("repository is empty", { status: 409 }));
    const result = await inspectProjectRepository({ url: "https://github.com/owner/repo" }, fetcher);
    expect(result.defaultBranch).toBe("");
    expect(result.branches).toEqual([]);
  });

  it("allows manual entry when branch suggestions cannot be loaded", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ full_name: "owner/repo", private: false, default_branch: "main" }))
      .mockResolvedValueOnce(new Response("branch list unavailable", { status: 403 }));
    const result = await inspectProjectRepository({ url: "https://github.com/owner/repo" }, fetcher);
    expect(result.branches).toEqual([]);
    expect(result.branchDiscoveryWarning).toBeTruthy();
  });

  it("stores private credentials through encryption and persists only a bound reference", async () => {
    persistence.createWorkspace.mockResolvedValue({ id: "workspace", metadata: { githubRepositoryPrivate: true } });
    persistence.createSecret.mockResolvedValue({ id: "secret" });
    const result = await attachDirectProjectRepositories({} as Db, {
      companyId: "company", projectId: "project", userId: "user", existingUrls: new Set(),
      repositories: [{ url: "https://github.com/o/r", fullName: "o/r", private: true, defaultBranch: "main", branches: ["main"], baseBranch: "release", accessToken: "private-token" }],
    });
    expect(persistence.createWorkspace).toHaveBeenCalledWith("project", expect.objectContaining({ repoRef: "release", defaultRef: "release" }));
    expect(persistence.createSecret).toHaveBeenCalledWith("company", expect.objectContaining({ provider: "local_encrypted", value: "private-token", providerMetadata: { purpose: "project_repository", projectId: "project", workspaceId: "workspace", repositoryUrl: "https://github.com/o/r" } }), { userId: "user" });
    expect(persistence.updateWorkspace).toHaveBeenCalledWith("project", "workspace", { metadata: { githubRepositoryPrivate: true, githubRepositoryTokenSecretId: "secret" } });
    expect(JSON.stringify(result)).not.toContain("private-token");
    expect(JSON.stringify(persistence.createWorkspace.mock.calls)).not.toContain("private-token");
  });

  it("does not retain tokens supplied for public repositories", async () => {
    persistence.createWorkspace.mockResolvedValue({ id: "workspace", metadata: {} });
    await attachDirectProjectRepositories({} as Db, {
      companyId: "company", projectId: "project", existingUrls: new Set(),
      repositories: [{ url: "https://github.com/o/r", fullName: "o/r", private: false, defaultBranch: "main", branches: ["main"], accessToken: "unneeded-token" }],
    });
    expect(persistence.createSecret).not.toHaveBeenCalled();
    expect(persistence.createWorkspace).toHaveBeenCalledWith("project", expect.objectContaining({ repoRef: "main", defaultRef: "main" }));
  });

  it("rejects an existing source without replacing any project workspace", async () => {
    await expect(attachDirectProjectRepositories({} as Db, {
      companyId: "company", projectId: "project", existingUrls: new Set(["https://github.com/o/r"]),
      repositories: [{ url: "https://github.com/o/r", fullName: "o/r", private: false, defaultBranch: "main", branches: ["main"] }],
    })).rejects.toThrow("more than once");
    expect(persistence.createWorkspace).not.toHaveBeenCalled();
    expect(persistence.createSecret).not.toHaveBeenCalled();
  });

  it("binds stored credentials to the company, project, workspace and repository", () => {
    const input = { companyId: "c", projectId: "p", workspaceId: "w", url: "https://github.com/o/r" };
    const secret = { companyId: "c", status: "active", providerMetadata: { purpose: "project_repository", projectId: "p", workspaceId: "w", repositoryUrl: input.url } };
    expect(repositoryTokenBindingMatches(secret, input)).toBe(true);
    for (const patch of [{ companyId: "other" }, { projectId: "other" }, { workspaceId: "other" }, { url: "https://github.com/o/other" }]) {
      expect(repositoryTokenBindingMatches(secret, { ...input, ...patch })).toBe(false);
    }
    expect(repositoryTokenBindingMatches({ ...secret, status: "disabled" }, input)).toBe(false);
  });
});
