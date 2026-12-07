#!/usr/bin/env bash
# Portable POSIX launcher (Linux/macOS) for Paperclip's `deepseek_harness` adapter.
# Windows equivalent: dsh.cmd (same directory). See README.md.
#
# Assumed layout: <root>/paperclip/integrations/dsh/dsh.sh and <root>/deepseek-harness
# Overrides: DSH_REPO (dsh repo path), DSH_NODE (node binary).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DSH_REPO="${DSH_REPO:-$(cd "$HERE/../../../deepseek-harness" && pwd)}"
DSH_NODE="${DSH_NODE:-node}"

export TSX_TSCONFIG_PATH="$DSH_REPO/tsconfig.json"

exec "$DSH_NODE" \
  --import "file://$DSH_REPO/node_modules/tsx/dist/loader.mjs" \
  "$DSH_REPO/apps/cli/src/bin.ts" \
  --patch "$HERE/kiro-gateway.patch.yml" \
  "$@"
