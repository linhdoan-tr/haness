import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({ root: fileURLToPath(new URL("..", import.meta.url)), test: { environment: "node", include: ["backend/src/services/kiro/*.test.ts", "backend/src/adapters/deepseek-harness/{gateway-profile,launch}.test.ts"] } });
