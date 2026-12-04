/**
 * End-to-end check for the GitLab integration against a mock GitLab server.
 * Connection save/test, repository listing, and attaching/replacing a project's
 * GitLab repositories. Cleans up afterwards.
 *
 *   DATABASE_URL=... BETTER_AUTH_SECRET=... PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=... \
 *   GITLAB_TEST_COMPANY_ID=<uuid> tsx server/scripts/verify-gitlab.ts
 */
import http from "node:http";
import { and, eq } from "drizzle-orm";
import { createDb, projects, gitlabConnections, projectGitlabRepos } from "@paperclipai/db";
import { gitlabService } from "../src/services/gitlab/service.js";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
  console.log("  ok -", msg);
}

function startMockGitlab(): Promise<{ url: string; close: () => void }> {
  const repos = [
    { id: 101, name: "api", path_with_namespace: "acme/api", description: "backend", web_url: "http://x/acme/api", default_branch: "main", last_activity_at: "2024-01-01" },
    { id: 102, name: "web", path_with_namespace: "acme/web", description: null, web_url: "http://x/acme/web", default_branch: "main", last_activity_at: "2024-01-02" },
    { id: 103, name: "infra", path_with_namespace: "acme/infra", description: "iac", web_url: "http://x/acme/infra", default_branch: "main", last_activity_at: "2024-01-03" },
  ];
  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    res.setHeader("Content-Type", "application/json");
    if (url.startsWith("/api/v4/user")) {
      res.end(JSON.stringify({ username: "mockuser", name: "Mock User" }));
      return;
    }
    const single = /^\/api\/v4\/projects\/(\d+)/.exec(url);
    if (single) {
      const repo = repos.find((r) => String(r.id) === single[1]);
      if (repo) { res.end(JSON.stringify(repo)); return; }
      res.statusCode = 404; res.end(JSON.stringify({ message: "404 Project Not Found" })); return;
    }
    if (url.startsWith("/api/v4/projects")) {
      const search = new URL(`http://x${url}`).searchParams.get("search");
      const list = search ? repos.filter((r) => r.path_with_namespace.includes(search)) : repos;
      res.end(JSON.stringify(list));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ message: "not found" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  const companyId = process.env.GITLAB_TEST_COMPANY_ID;
  if (!dbUrl || !companyId) throw new Error("DATABASE_URL and GITLAB_TEST_COMPANY_ID required");
  const db = createDb(dbUrl);
  const svc = gitlabService(db);
  const mock = await startMockGitlab();

  const [project] = await db
    .insert(projects)
    .values({ companyId, name: `__gitlab_verify_${Date.now()}` })
    .returning({ id: projects.id });

  try {
    console.log("1) save + test connection");
    await svc.saveConnection(companyId, { baseUrl: mock.url, token: "glpat-mock" }, null);
    assert((await svc.testConnection(companyId)) === "Mock User", "test connection returns the account name");

    console.log("2) list available repos");
    assert((await svc.listAvailableRepos(companyId)).length === 3, "lists all repos");
    assert((await svc.listAvailableRepos(companyId, "web")).length === 1, "search filters repos");

    console.log("3) attach repos to a project");
    const repos = await svc.listAvailableRepos(companyId);
    await svc.setProjectRepos(companyId, project.id, repos.slice(0, 2).map((r) => ({ gitlabProjectId: r.id, name: r.name, pathWithNamespace: r.pathWithNamespace, webUrl: r.webUrl })));
    assert((await svc.listProjectRepos(companyId, project.id)).length === 2, "two repos attached");

    console.log("4) replace set (idempotent full-set update)");
    await svc.setProjectRepos(companyId, project.id, [{ gitlabProjectId: repos[2].id, name: repos[2].name, pathWithNamespace: repos[2].pathWithNamespace, webUrl: repos[2].webUrl }]);
    const after = await svc.listProjectRepos(companyId, project.id);
    assert(after.length === 1 && after[0].pathWithNamespace === "acme/infra", "set replaced to a single repo");

    console.log("5) resolve single repo by id");
    assert((await svc.resolveRepo(companyId, "101")).pathWithNamespace === "acme/api", "resolveRepo returns the repo");

    console.log("\nALL GITLAB CHECKS PASSED");
  } finally {
    await db.delete(projectGitlabRepos).where(and(eq(projectGitlabRepos.companyId, companyId), eq(projectGitlabRepos.projectId, project.id)));
    await db.delete(projects).where(eq(projects.id, project.id));
    await db.delete(gitlabConnections).where(eq(gitlabConnections.companyId, companyId));
    mock.close();
    console.log("cleaned up test data");
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error("\nVERIFY FAILED:", err?.message ?? err);
  process.exit(1);
});
