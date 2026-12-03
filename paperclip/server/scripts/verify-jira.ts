/**
 * End-to-end check for Jira tracking (Phase 1–3) against a mock Jira server.
 * Pull (Jira → Paperclip), native task creation, idempotent re-import, status
 * resync, and push (Paperclip → Jira via transitions). Cleans up afterwards.
 *
 *   DATABASE_URL=... BETTER_AUTH_SECRET=... PAPERCLIP_TOOL_ACTION_SIGNING_SECRET=... \
 *   JIRA_TEST_COMPANY_ID=<uuid> tsx server/scripts/verify-jira.ts
 */
import http from "node:http";
import { eq } from "drizzle-orm";
import { createDb, companies, issues, jiraConnections, jiraIssueLinks } from "@paperclipai/db";
import { jiraService } from "../src/services/jira/service.js";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
  console.log("  ok -", msg);
}

const CATEGORY_BY_TRANSITION: Record<string, { name: string; key: string }> = {
  "11": { name: "To Do", key: "new" },
  "21": { name: "In Progress", key: "indeterminate" },
  "31": { name: "Done", key: "done" },
};

function startMockJira(): Promise<{ url: string; close: () => void; category: () => string }> {
  const state = { name: "To Do", key: "new" }; // current status of TEST-1
  const issueBody = () => ({
    key: "TEST-1",
    id: "10001",
    fields: {
      summary: "Mock tracked issue",
      status: { name: state.name, statusCategory: { key: state.key } },
      issuetype: { name: "Task" },
      priority: { name: "Medium" },
      assignee: null,
    },
  });
  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    res.setHeader("Content-Type", "application/json");
    if (url.startsWith("/rest/api/3/myself")) {
      res.end(JSON.stringify({ displayName: "Mock Admin", emailAddress: "mock@example.com" }));
      return;
    }
    if (url.startsWith("/rest/api/3/search/jql")) {
      res.end(JSON.stringify({ issues: [issueBody()] }));
      return;
    }
    if (url.includes("/transitions")) {
      if (req.method === "POST") {
        let data = "";
        req.on("data", (c) => (data += c));
        req.on("end", () => {
          const id = JSON.parse(data || "{}")?.transition?.id as string;
          const target = CATEGORY_BY_TRANSITION[id];
          if (target) Object.assign(state, target);
          res.statusCode = 204;
          res.end();
        });
        return;
      }
      res.end(JSON.stringify({
        transitions: Object.entries(CATEGORY_BY_TRANSITION).map(([id, c]) => ({ id, name: c.name, to: { statusCategory: { key: c.key } } })),
      }));
      return;
    }
    if (url.startsWith("/rest/api/3/issue/")) {
      res.end(JSON.stringify(issueBody()));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ errorMessages: ["not found"] }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close(), category: () => state.key });
    });
  });
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  const companyId = process.env.JIRA_TEST_COMPANY_ID;
  if (!dbUrl || !companyId) throw new Error("DATABASE_URL and JIRA_TEST_COMPANY_ID required");
  const db = createDb(dbUrl);
  const svc = jiraService(db);
  const mock = await startMockJira();

  let createdIssueId: string | null = null;
  const counterBefore = await db
    .select({ c: companies.issueCounter })
    .from(companies)
    .where(eq(companies.id, companyId))
    .then((r) => r[0]?.c ?? 0);

  try {
    console.log("1) save + test connection");
    await svc.saveConnection(companyId, { baseUrl: mock.url, email: "mock@example.com", token: "mock-token" }, null);
    assert((await svc.testConnection(companyId)) === "Mock Admin", "test connection returns the account name");

    console.log("2) search + import → native board task");
    assert((await svc.search(companyId, "project = TEST")).length === 1, "search returns issues");
    const tracked = await svc.importIssue(companyId, { jiraKey: "TEST-1", projectId: null, userId: null });
    createdIssueId = tracked.issueId;
    assert(/^.+-\d+$/.test(tracked.identifier ?? ""), `native issue has board identifier (${tracked.identifier})`);
    assert(tracked.status === "todo", "To Do → todo");

    console.log("3) idempotent re-import");
    assert((await svc.importIssue(companyId, { jiraKey: "TEST-1", projectId: null, userId: null })).issueId === tracked.issueId, "no duplicate task");

    console.log("4) PUSH: Paperclip status → Jira");
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, tracked.issueId));
    const push = await svc.pushAll(companyId);
    assert(push.pushed === 1, "one status change pushed to Jira");
    assert(mock.category() === "done", "Jira moved to the 'done' category via transition");

    console.log("5) PUSH is idempotent when already in sync");
    assert((await svc.pushAll(companyId)).pushed === 0, "nothing pushed when Jira already matches");

    console.log("6) two-way sync");
    await db.update(issues).set({ status: "in_progress" }).where(eq(issues.id, tracked.issueId));
    const sync = await svc.syncAll(companyId);
    assert(sync.pushed === 1, "sync pushed the in_progress change");
    assert(mock.category() === "indeterminate", "Jira moved to in_progress after sync");

    console.log("\nALL JIRA PHASE 1-3 CHECKS PASSED");
  } finally {
    await db.delete(jiraIssueLinks).where(eq(jiraIssueLinks.companyId, companyId));
    if (createdIssueId) await db.delete(issues).where(eq(issues.id, createdIssueId));
    await db.delete(jiraConnections).where(eq(jiraConnections.companyId, companyId));
    await db.update(companies).set({ issueCounter: counterBefore }).where(eq(companies.id, companyId));
    mock.close();
    console.log("cleaned up test data");
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error("\nVERIFY FAILED:", err?.message ?? err);
  process.exit(1);
});
