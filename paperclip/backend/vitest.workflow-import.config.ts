import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({ root: fileURLToPath(new URL("..", import.meta.url)), test: { environment: "node", include: ["packages/shared/src/workflow-import.test.ts", "packages/shared/src/agent-import.test.ts", "backend/src/services/workflow-import.test.ts"] } });
