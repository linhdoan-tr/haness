// Generates generated/bmad.json from the vendored BMAD-METHOD (v4) core files.
//
// The manifest embeds, for each of the 10 canonical BMAD agents, its identity
// (id/name/title/icon/whenToUse) and the full persona markdown, plus the entire
// set of bmad-core files keyed by the workspace-relative path they must be
// written to at execution time (.bmad-core/**). common/tasks and common/utils
// are flattened into .bmad-core/{tasks,utils} because every agent references
// them as {root}/{type}/{name} with root = .bmad-core.
//
// Run: pnpm --filter @paperclipai/bmad-catalog build:manifest
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join, dirname, relative, posix } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");
const vendor = join(pkgRoot, "vendor");
const bmadCore = join(vendor, "bmad-core");
const common = join(vendor, "common");

// Canonical presentation order for the UI role picker.
const ROLE_ORDER = [
  "analyst", "pm", "architect", "po", "sm",
  "dev", "qa", "ux-expert", "bmad-orchestrator", "bmad-master",
];

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

// Map a vendored file to the workspace-relative path it is materialized at.
function targetPath(absFile) {
  const relCore = relative(bmadCore, absFile);
  if (!relCore.startsWith("..")) return posix.join(".bmad-core", relCore.split(/[\\/]/).join("/"));
  const relCommon = relative(common, absFile);
  const parts = relCommon.split(/[\\/]/);
  // common/tasks/* -> .bmad-core/tasks/* ; common/utils/* -> .bmad-core/utils/*
  if (parts[0] === "tasks" || parts[0] === "utils") return posix.join(".bmad-core", parts.join("/"));
  return posix.join(".bmad-core", "common", parts.join("/"));
}

function parseAgent(md) {
  const block = (md.match(/\nagent:\n([\s\S]*?)\npersona:/) || [,""])[1];
  const field = (k) => {
    const m = block.match(new RegExp(`^\\s*${k}:\\s*(.+)$`, "m"));
    return m ? m[1].trim().replace(/^['"]|['"]$/g, "") : "";
  };
  return {
    id: field("id"),
    name: field("name"),
    title: field("title"),
    icon: field("icon"),
    whenToUse: field("whenToUse"),
  };
}

const files = walk(vendor)
  .filter((f) => /\.(md|ya?ml|txt)$/i.test(f) && !/LICENSE/i.test(f))
  .map((f) => ({ path: targetPath(f), content: readFileSync(f, "utf8") }))
  .sort((a, b) => a.path.localeCompare(b.path));

const agentsDir = join(bmadCore, "agents");
const roles = readdirSync(agentsDir)
  .filter((f) => f.endsWith(".md"))
  .map((f) => {
    const content = readFileSync(join(agentsDir, f), "utf8");
    const meta = parseAgent(content);
    return { ...meta, agentPath: posix.join(".bmad-core", "agents", f), persona: content };
  })
  .filter((r) => r.id)
  .sort((a, b) => {
    const ia = ROLE_ORDER.indexOf(a.id), ib = ROLE_ORDER.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });

const pkgVersion = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")).version;
const manifest = {
  schema: 1,
  source: "bmad-method",
  bmadVersion: "4.44.3",
  packageVersion: pkgVersion,
  roleOrder: ROLE_ORDER,
  roles,
  files,
};

const genDir = join(pkgRoot, "generated");
mkdirSync(genDir, { recursive: true });
writeFileSync(join(genDir, "bmad.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`bmad-catalog: wrote generated/bmad.json — ${roles.length} roles, ${files.length} files (${(JSON.stringify(manifest).length / 1024) | 0} KB)`);
