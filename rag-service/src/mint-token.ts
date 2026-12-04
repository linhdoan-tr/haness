/**
 * CLI nhỏ để mint token per-company (dùng cho test/dev).
 *
 *   pnpm mint-token <companyId> [ttlSeconds]
 *
 * Dùng RAG_SERVICE_SECRET hiện tại. Trong sản phẩm, paperclip mint token này
 * theo đúng định dạng (xem src/token.ts) — đây chỉ là tiện ích kiểm thử.
 */
import { config } from "./config.js";
import { mintToken } from "./token.js";

const companyId = process.argv[2];
const ttl = process.argv[3] ? Number(process.argv[3]) : 3600;

if (!companyId) {
  console.error("Usage: pnpm mint-token <companyId> [ttlSeconds]");
  process.exit(1);
}

process.stdout.write(mintToken(companyId, config.secret, ttl) + "\n");
