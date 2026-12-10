import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Finite cross-layer qualification for Agent Tasks. The ordinary package suites
// still discover these files; this config also works in checkouts whose broader
// server setup fixtures are unavailable. DB acceptance is explicitly opt-in.
export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  test: {
    environment: "node",
    include: [
      "backend/src/services/agent-task-{api-acceptance,approval,brief,durable,graph,outcome,workflow-type,workspace}.test.ts",
      "backend/src/adapters/deepseek-harness/output-projection.test.ts",
      "packages/shared/src/agent-task-spec.test.ts",
    ],
    hookTimeout: 90000,
    testTimeout: 30000,
  },
});
