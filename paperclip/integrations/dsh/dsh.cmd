@echo off
setlocal
rem ---------------------------------------------------------------------------
rem Portable launcher so Paperclip's `deepseek_harness` adapter can run the
rem DeepSeek Harness (dsh) CLI from source. No global install / built bin needed.
rem
rem Assumed repo layout (siblings under one root):
rem   <root>\paperclip\integrations\dsh\dsh.cmd   (this file)
rem   <root>\deepseek-harness\                     (the dsh repo)
rem
rem Point the agent's adapterConfig.command at this file. Everything else resolves
rem relative to it, so moving the repo to another machine keeps working as long as
rem the two siblings stay together AND the dsh repo has had `pnpm install` run.
rem
rem Per-machine overrides (optional, set in the agent env or the shell):
rem   DSH_REPO  - absolute path to the deepseek-harness repo (if not the sibling)
rem   DSH_NODE  - path to node.exe (if `node` is not resolvable in the spawn env)
rem ---------------------------------------------------------------------------

rem Resolve the dsh repo to a normalized absolute path unless DSH_REPO is set.
if not defined DSH_REPO for %%I in ("%~dp0..\..\..\deepseek-harness") do set "DSH_REPO=%%~fI"
if not defined DSH_NODE set "DSH_NODE=node"

set "DSH_OVERLAY=%~dp0kiro-gateway.patch.yml"
rem Make tsx apply the dsh repo's tsconfig "paths" so workspace packages
rem (e.g. @deepseek-ai/cordis) resolve to source, not a stale built export.
set "TSX_TSCONFIG_PATH=%DSH_REPO%\tsconfig.json"

rem Paperclip may spawn the adapter with a minimal env (no usable PATH on some
rem setups). Append common Windows + Node locations so `node`/tsx resolve.
rem Harmless when PATH is already correct.
set "PATH=%PATH%;C:\Program Files\nodejs;%LOCALAPPDATA%\Programs\nodejs;C:\Windows\System32;C:\Windows;C:\Program Files\Git\bin;C:\Program Files\Git\usr\bin"

rem node --import needs a file:// URL; use forward slashes.
set "DSH_REPO_URL=%DSH_REPO:\=/%"
"%DSH_NODE%" --import "file:///%DSH_REPO_URL%/node_modules/tsx/dist/loader.mjs" "%DSH_REPO%\apps\cli\src\bin.ts" --patch "%DSH_OVERLAY%" %*
