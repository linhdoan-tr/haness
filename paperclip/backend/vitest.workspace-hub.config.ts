import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({root: fileURLToPath(new URL("..", import.meta.url)), test: {
  environment: "node", include: ["backend/src/services/project-workspace-{governance,context,hub-acceptance}.test.ts", "backend/src/services/project-profile-execution.test.ts"],
  hookTimeout: 90000, testTimeout: 30000,
}});
