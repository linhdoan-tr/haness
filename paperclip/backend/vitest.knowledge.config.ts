import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Standalone route coverage without the full-stack database test setup.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: { environment: "node", include: ["src/routes/rag.test.ts"], maxWorkers: 1 },
});
