import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { canonicalWorkspaceHash } from "./project-workspace-governance.js";

const excluded = new Set([".git", "node_modules", ".venv", "__pycache__", ".turbo", ".next", "dist", "build"]);
/** Same source exclusions as the directory runner. Unlike a best-effort diff,
 * admission fails on incomplete reads, symlinks or scan limits. No file is executed. */
export async function fingerprintWorkspaceDirectory(directory: string) {
  const root = await realpath(directory);
  const queue = [root];
  const files: Record<string, string> = {};
  let entries = 0, bytes = 0;
  while (queue.length) {
    const dir = queue.pop()!;
    for (const entry of await readdir(dir, {withFileTypes: true})) {
      if (++entries > 50000) throw new Error("WORKSPACE_SCAN_LIMIT: source fingerprint exceeds 50,000 entries");
      const absolute = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error("WORKSPACE_SYMLINK_UNSUPPORTED: local pilot admission cannot certify linked source paths");
      if (entry.isDirectory()) { if (!excluded.has(entry.name)) queue.push(absolute); continue; }
      if (!entry.isFile()) throw new Error("WORKSPACE_SPECIAL_FILE_UNSUPPORTED");
      const stat = await lstat(absolute);
      bytes += stat.size;
      if (stat.size > 20 * 1024 * 1024 || bytes > 128 * 1024 * 1024) throw new Error("WORKSPACE_SCAN_LIMIT: source exceeds fingerprint size limits");
      files[path.relative(root, absolute).split(path.sep).join("/")] = createHash("sha256").update(await readFile(absolute)).digest("hex");
    }
  }
  return canonicalWorkspaceHash(files);
}
