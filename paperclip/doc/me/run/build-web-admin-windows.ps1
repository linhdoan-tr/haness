#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Build (and optionally run) the Paperclip web admin on Windows.

.DESCRIPTION
    The Paperclip "web admin" is the @paperclipai/ui package (Vite SPA) that the
    @paperclipai/server serves together with the onboarding/console pages at
    http://localhost:3100. This script sequences the repo's own pnpm scripts in
    the right order for a fresh Windows checkout and bakes in every Windows
    workaround this machine needs, so the admin can be built end to end with one
    command.

    Applied workarounds (documented in the project notes):
      * pnpm resolved from PATH, else the Corepack shim.
      * Long-path .npmrc (virtual-store-dir=C:\pv, max-length=60) is verified.
      * POSIX build steps run through Git Bash via .npmrc script-shell.
      * git core.longpaths is enabled; core.autocrlf=false is checked.
      * Embedded Postgres is bypassed: DATABASE_URL points at the external
        Docker Postgres on port 5433 (container: paperclip-postgres).
      * The native Rust runner (paperclip-runnerd) is NOT built here; a
        placeholder binary is used via PAPERCLIP_RUNNER_BINARY so dev can boot.
        Agent task execution stays non-functional until a real runner is built
        (install Rust via rustup) or a prebuilt binary is supplied.
      * @paperclipai/plugin-sdk is pre-built to avoid ERR_MODULE_NOT_FOUND.

    Stages (controlled by -Stage):
        check     prerequisites + Windows environment checks only
        install   pnpm install + pre-build plugin-sdk
        web       vite build of @paperclipai/ui  -> ui/dist   (the web admin)
        server    build @paperclipai/server (optional; may need the Rust runner)
        run       launch the admin (dev stack by default) at -Port

    Default (-Stage all) runs: check -> install -> web.
    Add -Run to start the admin after building. Use -Stage run to only run.

.PARAMETER Stage
    Which stage to run: all, check, install, web, server, run. Default: all.

.PARAMETER Run
    After a successful build, start the web admin (see -RunMode).

.PARAMETER RunMode
    How to run the admin:
        dev       Full dev stack (server + UI) at -Port via 'pnpm dev'. Default.
                  This is how http://localhost:3100/onboarding is served.
        ui-only   Only the Vite UI dev server ('pnpm dev:ui'), no backend.
        preview   Serve the built ui/dist with 'vite preview' (needs 'web' first).

    The project-root paperclip/.env is loaded into the environment FIRST (see
    Import-DotEnv); values below are resolved as: explicit flag > the matching key
    in .env / the environment > built-in default.

.PARAMETER Port
    Port for the dev stack. Resolved: -Port > PORT in .env > 3100.

.PARAMETER DatabaseUrl
    External Postgres connection string used for the run stage.
    Resolved: -DatabaseUrl > DATABASE_URL in .env >
    postgres://paperclip:paperclip@localhost:5433/paperclip

.PARAMETER RunnerBinary
    Path to the paperclip-runnerd binary (or placeholder) set as
    PAPERCLIP_RUNNER_BINARY. Resolved: -RunnerBinary > PAPERCLIP_RUNNER_BINARY in
    .env > C:\pv\paperclip-runnerd.placeholder.exe (created empty if missing).

.PARAMETER CorepackNpmRegistry
    npm registry Corepack uses to download the pinned pnpm. Exported as
    COREPACK_NPM_REGISTRY before any pnpm/corepack call so a fresh machine (or one
    behind a mirror/proxy) can fetch pnpm. Resolved: -CorepackNpmRegistry >
    COREPACK_NPM_REGISTRY in .env > https://registry.npmjs.org

.PARAMETER NoFrozenLockfile
    Run 'pnpm install' without --frozen-lockfile (allows lockfile updates).

.PARAMETER SkipInstall
    Skip the install stage (use when node_modules is already current).

.EXAMPLE
    pwsh -File scripts/build-web-admin-windows.ps1
    Check env, install deps, build the web admin (ui/dist).

.EXAMPLE
    pwsh -File scripts/build-web-admin-windows.ps1 -Run
    Build the web admin, then start the dev stack at http://localhost:3100.

.EXAMPLE
    pwsh -File scripts/build-web-admin-windows.ps1 -Stage run -SkipInstall
    Just run the already-built admin (dev stack) without rebuilding.

.EXAMPLE
    pwsh -File scripts/build-web-admin-windows.ps1 -Stage web -SkipInstall
    Only produce the production UI bundle (ui/dist).
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'check', 'install', 'web', 'server', 'run')]
    [string]$Stage = 'all',

    [switch]$Run,

    [ValidateSet('dev', 'ui-only', 'preview')]
    [string]$RunMode = 'dev',

    # 0 means "not passed": the effective port is resolved after the .env is
    # loaded (explicit -Port > PORT in .env/environment > 3100).
    [int]$Port = 0,

    # Empty means "not passed": resolved after the .env is loaded
    # (explicit flag > the key in .env/environment > built-in default).
    [string]$DatabaseUrl = '',

    [string]$RunnerBinary = '',

    # Corepack's npm registry for fetching the pinned pnpm. Set so a fresh machine
    # (or one behind a proxy/mirror) can download pnpm; resolved after the .env is
    # loaded (explicit flag > COREPACK_NPM_REGISTRY in .env/environment > npmjs).
    [string]$CorepackNpmRegistry = '',

    # RAG / Knowledge "Second Brain": where the rag-service runs and the shared
    # secret paperclip uses to mint per-company tokens for it.
    # Precedence (handled in Set-PaperclipEnv): explicit -RagServiceUrl /
    # -RagServiceSecret  >  an existing RAG_SERVICE_URL/RAG_SERVICE_SECRET already
    # in the environment  >  the project's .env file  >  the backend's built-in
    # localhost default. The script leaves these UNSET when you don't pass them,
    # so the .env file is the source of truth and is never overridden by a baked-in
    # default. Only when there is no .env does the backend fall back to
    # http://127.0.0.1:8900.
    [string]$RagServiceUrl = $(if ($env:RAG_SERVICE_URL) { $env:RAG_SERVICE_URL } else { '' }),

    [string]$RagServiceSecret = $(if ($env:RAG_SERVICE_SECRET) { $env:RAG_SERVICE_SECRET } else { '' }),

    [switch]$NoFrozenLockfile,

    [switch]$SkipInstall
)

# Fail fast on any error.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Repository root. This script lives in paperclip/doc/me/run/, so the repo root
# (paperclip/) is three directory levels up from $PSScriptRoot.
$RepoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
Set-Location $RepoRoot

# Read a single KEY=value from a .env file (the backend's server process runs with
# cwd=backend/, so it never loads the project-root paperclip/.env itself; the
# launcher bridges the RAG keys from it). Returns $null when the file or key is
# absent, so "no .env" cleanly leaves the setting unset and the backend defaults.
function Get-DotEnvValue([string]$EnvPath, [string]$Key) {
    if (-not (Test-Path -LiteralPath $EnvPath)) { return $null }
    foreach ($line in Get-Content -LiteralPath $EnvPath) {
        $trimmed = $line.Trim()
        if ($trimmed -eq '' -or $trimmed.StartsWith('#')) { continue }
        $eq = $trimmed.IndexOf('=')
        if ($eq -lt 1) { continue }
        if ($trimmed.Substring(0, $eq).Trim() -ne $Key) { continue }
        $value = $trimmed.Substring($eq + 1).Trim()
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        return $value
    }
    return $null
}

# Load EVERY KEY=value from the project-root .env into this process's environment so
# the whole build/run inherits it (the backend runs with cwd=backend/ and never loads
# the repo-root paperclip/.env on its own). A variable already present in the real
# environment wins (so an explicit `$env:X=...` or a CI value is never clobbered); a
# key only in .env fills the gap; anything in neither falls back to a built-in default
# below. Returns the list of keys it applied, for the summary.
function Import-DotEnv([string]$EnvPath) {
    $applied = @()
    if (-not (Test-Path -LiteralPath $EnvPath)) { return $applied }
    foreach ($line in Get-Content -LiteralPath $EnvPath) {
        $trimmed = $line.Trim()
        if ($trimmed -eq '' -or $trimmed.StartsWith('#')) { continue }
        $eq = $trimmed.IndexOf('=')
        if ($eq -lt 1) { continue }
        $key = $trimmed.Substring(0, $eq).Trim()
        $value = $trimmed.Substring($eq + 1).Trim()
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        # Real-environment value wins; .env only fills what is unset.
        if ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($key, 'Process'))) {
            Set-Item -Path "Env:$key" -Value $value
            $applied += $key
        }
    }
    return $applied
}

# Always look at .env FIRST, then fall back to defaults for anything it does not set.
$EnvFile = Join-Path $RepoRoot '.env'
$script:DotEnvApplied = @(Import-DotEnv $EnvFile)

# Resolve the config the script drives. Precedence for each: explicit flag > the key
# loaded from .env / the real environment > built-in default.
if (-not $DatabaseUrl) { $DatabaseUrl = if ($env:DATABASE_URL) { $env:DATABASE_URL } else { 'postgres://paperclip:paperclip@localhost:5433/paperclip' } }
if ($Port -le 0) { $Port = if ($env:PORT) { [int]$env:PORT } else { 3100 } }
if (-not $RunnerBinary) { $RunnerBinary = if ($env:PAPERCLIP_RUNNER_BINARY) { $env:PAPERCLIP_RUNNER_BINARY } else { 'C:\pv\paperclip-runnerd.placeholder.exe' } }
if (-not $CorepackNpmRegistry) { $CorepackNpmRegistry = if ($env:COREPACK_NPM_REGISTRY) { $env:COREPACK_NPM_REGISTRY } else { 'https://registry.npmjs.org' } }
# Export the Corepack registry BEFORE any pnpm/corepack call so a fresh machine can
# download the pinned pnpm (this is what makes `corepack ... pnpm` resolve instead of
# failing to fetch it). Child processes inherit it.
$env:COREPACK_NPM_REGISTRY = $CorepackNpmRegistry

# Nested pnpm invocations in the repo's scripts run through the Git Bash
# script-shell (.npmrc) and call bare `pnpm`; that child shell only finds pnpm if
# the Corepack pnpm shim is on PATH. Without this, `pnpm dev` dies with
# "/usr/bin/bash: pnpm: command not found". Prepend the shim dir if present.
$PnpmShimDir = Join-Path $env:LOCALAPPDATA 'pnpm-shim'
$env:PATH = "$PnpmShimDir;$env:PATH"

# ----- helpers --------------------------------------------------------------

function Write-Stage {
    param([string]$Message)
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Message)
    Write-Host "    $Message" -ForegroundColor Green
}

function Write-Warn {
    param([string]$Message)
    Write-Host "    $Message" -ForegroundColor Yellow
}

# Resolve the pnpm invocation: prefer a pnpm on PATH, else Corepack's shim.
$script:PnpmExe = $null
$script:PnpmArgsPrefix = @()
function Resolve-Pnpm {
    $onPath = Get-Command pnpm -ErrorAction SilentlyContinue
    if ($onPath) {
        $script:PnpmExe = $onPath.Source
        $script:PnpmArgsPrefix = @()
        Write-Ok "Using pnpm: $($onPath.Source)"
        return
    }
    $corepack = Get-Command corepack -ErrorAction SilentlyContinue
    if ($corepack) {
        $script:PnpmExe = $corepack.Source
        $script:PnpmArgsPrefix = @('pnpm')
        Write-Warn "pnpm not on PATH; using Corepack shim ($($corepack.Source) pnpm)."
        Write-Warn "Tip: 'corepack enable' installs a persistent pnpm shim."
        return
    }
    throw "Neither 'pnpm' nor 'corepack' was found on PATH. Install Node 24 (ships Corepack) or pnpm."
}

# Run a pnpm command and stop the whole script if it exits non-zero.
function Invoke-Pnpm {
    param([Parameter(Mandatory, ValueFromRemainingArguments)] [string[]]$PnpmArgs)
    $allArgs = $script:PnpmArgsPrefix + $PnpmArgs
    Write-Host "    > $script:PnpmExe $($allArgs -join ' ')" -ForegroundColor DarkGray
    & $script:PnpmExe @allArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed (exit $LASTEXITCODE): pnpm $($PnpmArgs -join ' ')"
    }
}

# ----- prerequisite + environment checks ------------------------------------

function Test-Prerequisites {
    Write-Stage 'Checking prerequisites and Windows environment'

    # Report the .env load (keys only, never values) and the Corepack registry.
    if (Test-Path -LiteralPath $EnvFile) {
        if ($script:DotEnvApplied.Count -gt 0) {
            Write-Ok ".env loaded ($($script:DotEnvApplied.Count) keys): $($script:DotEnvApplied -join ', ')"
        } else {
            Write-Ok ".env present; all its keys were already set in the environment."
        }
    } else {
        Write-Warn "No .env at $EnvFile; using built-in defaults for DATABASE_URL/PORT/runner/registry."
    }
    Write-Ok "COREPACK_NPM_REGISTRY  = $env:COREPACK_NPM_REGISTRY"

    # Node (repo pins .nvmrc = 24).
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { throw "Node.js was not found on PATH. Install Node 24 (see .nvmrc)." }
    $nodeVersion = (& node -v).TrimStart('v')
    $major = [int](($nodeVersion -split '\.')[0])
    Write-Ok "Node $nodeVersion"
    if ($major -ne 24) {
        Write-Warn "Node $nodeVersion is not the pinned major (.nvmrc = 24). Build may still work; prefer Node 24."
    }

    Resolve-Pnpm

    # Git Bash backs the .npmrc script-shell; POSIX build steps need it.
    $gitBash = 'C:/Program Files/Git/bin/bash.exe'
    if (Test-Path $gitBash) { Write-Ok "Git Bash present (script-shell): $gitBash" }
    else { Write-Warn "Git Bash not found at $gitBash; POSIX build steps (mkdir -p, cp, &&) may fail. Install Git for Windows." }

    # .npmrc long-path + script-shell workarounds.
    $npmrc = Join-Path $RepoRoot '.npmrc'
    if (Test-Path $npmrc) {
        $npmrcText = Get-Content $npmrc -Raw
        if ($npmrcText -match 'virtual-store-dir') { Write-Ok ".npmrc long-path workaround present." }
        else { Write-Warn ".npmrc has no virtual-store-dir; long paths may hit ENAMETOOLONG during install." }
        if ($npmrcText -match 'script-shell') { Write-Ok ".npmrc script-shell (Git Bash) present." }
        else { Write-Warn ".npmrc has no script-shell; POSIX build steps may fail under cmd.exe." }
    }
    else {
        Write-Warn ".npmrc missing; expected virtual-store-dir=C:\pv and script-shell=Git Bash."
    }

    # Git long paths (patched deps have very deep trees).
    if (Get-Command git -ErrorAction SilentlyContinue) {
        & git config core.longpaths true 2>$null
        Write-Ok "git core.longpaths enabled."
        $autocrlf = (& git config --get core.autocrlf 2>$null)
        if ($autocrlf -and $autocrlf -ne 'false') {
            Write-Warn "git core.autocrlf=$autocrlf. CRLF can corrupt .sql migration hashes; prefer 'git config core.autocrlf false'."
        }
    }
    else {
        Write-Warn "git not found on PATH; some generators/gates may fail."
    }

    # External Postgres reachability (run stage needs it; build does not).
    $pgPort = 5433
    try {
        $probe = Test-NetConnection -ComputerName 'localhost' -Port $pgPort -WarningAction SilentlyContinue
        if ($probe.TcpTestSucceeded) { Write-Ok "External Postgres reachable on localhost:$pgPort." }
        else { Write-Warn "No listener on localhost:$pgPort. Start it (docker start paperclip-postgres) before the run stage." }
    }
    catch {
        Write-Warn "Could not probe Postgres on localhost:$pgPort."
    }
}

# ----- shared environment for build + run -----------------------------------

function Set-PaperclipEnv {
    # Ensure the Rust-runner placeholder exists, then wire the env the dev stack
    # reads. Harmless for the build stages; required for the run stage.
    $runnerDir = Split-Path -Parent $RunnerBinary
    if ($runnerDir -and -not (Test-Path $runnerDir)) {
        New-Item -ItemType Directory -Force -Path $runnerDir | Out-Null
    }
    if (-not (Test-Path $RunnerBinary)) {
        New-Item -ItemType File -Path $RunnerBinary | Out-Null
        Write-Warn "Created empty runner placeholder: $RunnerBinary"
        Write-Warn "Agent task execution will NOT work until a real paperclip-runnerd is built (install Rust)."
    }
    $env:PAPERCLIP_RUNNER_BINARY = $RunnerBinary
    $env:DATABASE_URL = $DatabaseUrl
    $env:PORT = "$Port"
    # RAG config precedence: explicit -RagServiceUrl/-RagServiceSecret (or a value
    # already in the environment) > the project's .env (paperclip/.env) > unset.
    # The backend server runs with cwd=backend/ and so never loads the repo-root
    # .env on its own, so the launcher bridges those two keys from it. When there is
    # no .env (and nothing explicit), the keys stay unset and the backend falls back
    # to http://127.0.0.1:8900.
    $envFile = Join-Path $RepoRoot '.env'
    $ragUrl = if ($RagServiceUrl) { $RagServiceUrl } else { Get-DotEnvValue $envFile 'RAG_SERVICE_URL' }
    $ragSecret = if ($RagServiceSecret) { $RagServiceSecret } else { Get-DotEnvValue $envFile 'RAG_SERVICE_SECRET' }
    $ragUrlSource = if ($RagServiceUrl) { 'explicit' } elseif ($ragUrl) { '.env' } else { 'unset -> backend default http://127.0.0.1:8900' }
    $ragSecretSource = if ($RagServiceSecret) { 'explicit' } elseif ($ragSecret) { '.env' } else { 'unset -> backend dev default' }
    if ($ragUrl) { $env:RAG_SERVICE_URL = $ragUrl } else { Remove-Item Env:RAG_SERVICE_URL -ErrorAction SilentlyContinue }
    if ($ragSecret) { $env:RAG_SERVICE_SECRET = $ragSecret } else { Remove-Item Env:RAG_SERVICE_SECRET -ErrorAction SilentlyContinue }
    Write-Ok "PAPERCLIP_RUNNER_BINARY = $env:PAPERCLIP_RUNNER_BINARY"
    Write-Ok "DATABASE_URL           = $env:DATABASE_URL"
    Write-Ok "PORT                   = $env:PORT"
    if ($env:RAG_SERVICE_URL) {
        Write-Ok "RAG_SERVICE_URL        = $env:RAG_SERVICE_URL ($ragUrlSource)"
    } else {
        Write-Ok "RAG_SERVICE_URL        = ($ragUrlSource)"
    }
    Write-Ok "RAG_SERVICE_SECRET     = ($ragSecretSource)"
}

# ----- stages ---------------------------------------------------------------

function Invoke-Install {
    Write-Stage 'Installing dependencies (pnpm install)'
    if ($NoFrozenLockfile) { Invoke-Pnpm install }
    else { Invoke-Pnpm install --frozen-lockfile }
    Write-Ok 'Dependencies installed.'

    # dev-runner builds the runner before plugin-sdk, so a fresh clone otherwise
    # hits ERR_MODULE_NOT_FOUND on plugin-sdk/dist. Pre-build it here.
    Write-Stage 'Pre-building @paperclipai/plugin-sdk'
    Invoke-Pnpm --filter '@paperclipai/plugin-sdk' build
    Write-Ok 'plugin-sdk built.'
}

function Invoke-Web {
    Write-Stage 'Building the web admin (@paperclipai/ui -> ui/dist)'
    Invoke-Pnpm --filter '@paperclipai/ui' build
    $dist = Join-Path $RepoRoot 'frontend/dist'
    if (Test-Path $dist) { Write-Ok "Web admin bundle built: $dist" }
    else { Write-Warn "Expected $dist was not found; check the Vite output above." }
}

function Invoke-ServerBuild {
    Write-Stage 'Building @paperclipai/server (optional)'
    Write-Warn "The server build prepares the runner vendor bundle; without a real"
    Write-Warn "Rust runner this stage can fail. Skip it if you only need the UI."
    Invoke-Pnpm --filter '@paperclipai/server' build
    Write-Ok 'Server built (server/dist).'
}

function Invoke-RunStage {
    Set-PaperclipEnv
    switch ($RunMode) {
        'dev' {
            Write-Stage "Starting the web admin dev stack at http://localhost:$Port"
            Write-Ok "Onboarding: http://localhost:$Port/onboarding   (Ctrl+C to stop)"
            # The repo's `dev` script re-invokes `pnpm` through the Git Bash
            # script-shell (.npmrc); that child shell is a login shell that resets
            # PATH, so a shim only on the PowerShell PATH is lost and `pnpm` is
            # "command not found". Run the whole stack inside Git Bash with the
            # pnpm shim exported on PATH. Env set by Set-PaperclipEnv (DATABASE_URL,
            # PORT, runner, RAG) is inherited by this child process.
            $gitBash = 'C:\Program Files\Git\bin\bash.exe'
            if (-not (Test-Path $gitBash)) { throw "Git Bash not found at $gitBash; required to run the dev stack." }
            # This machine has no `pnpm` on PATH (only Corepack). The repo's dev
            # script re-enters via the Git Bash script-shell and calls bare `pnpm`,
            # which then fails with "pnpm: command not found". Create a real pnpm
            # wrapper that delegates to Corepack and put its dir on the Git Bash
            # PATH, so every bare `pnpm` in the chain resolves. No admin needed.
            $corepackCmd = Join-Path $env:ProgramFiles 'nodejs\corepack.cmd'
            $corepackPosix = '/' + $env:ProgramFiles.Substring(0, 1).ToLower() + ($env:ProgramFiles.Substring(2) -replace '\\', '/') + '/nodejs/corepack'
            $shimDir = Join-Path $RepoRoot '.paperclip\pnpm-bin'
            New-Item -ItemType Directory -Force -Path $shimDir | Out-Null
            # dev-runner invokes pnpm from Git Bash (bare `pnpm`), from Node with
            # shell:true on Windows (`pnpm.cmd` via cmd.exe), and sometimes via
            # PowerShell (`pnpm.ps1`). Provide all three, each delegating to Corepack.
            [System.IO.File]::WriteAllText((Join-Path $shimDir 'pnpm'), "#!/bin/sh`nexec '$corepackPosix' pnpm `"`$@`"`n")
            [System.IO.File]::WriteAllText((Join-Path $shimDir 'pnpm.cmd'), "@echo off`r`n`"$corepackCmd`" pnpm %*`r`n")
            [System.IO.File]::WriteAllText((Join-Path $shimDir 'pnpm.ps1'), "& `"$corepackCmd`" pnpm @args`r`n")
            $shimPosix = '/' + $shimDir.Substring(0, 1).ToLower() + ($shimDir.Substring(2) -replace '\\', '/')
            # Put the shim dir on PATH for both the Git Bash chain (POSIX form) and
            # any Windows child cmd.exe (Git Bash converts PATH when launching exes).
            $env:PATH = "$shimDir;$env:PATH"
            # Capture ALL output to a persistent log via `tee` (inside Git Bash so
            # PS5.1 doesn't wrap native stderr). dev-runner spawns its children with
            # stdio:"inherit", so the server + UI output flows into this same stream
            # and is saved too. If a window flashes and closes on a crash, the cause
            # survives in this file. Output still streams live to the terminal.
            $logWin = Join-Path $RepoRoot '.paperclip\dev-run.log'
            $logPosix = '/' + $logWin.Substring(0, 1).ToLower() + ($logWin.Substring(2) -replace '\\', '/')
            Write-Ok "Log (xem tại đây nếu cửa sổ crash/đóng): $logWin"
            & $gitBash -lc "export PATH=`"${shimPosix}:`$PATH`"; pnpm dev 2>&1 | tee `"${logPosix}`""
            Write-Warn "Dev stack đã dừng. Log đầy đủ: $logWin"
        }
        'ui-only' {
            Write-Stage 'Starting the Vite UI dev server only (no backend)'
            Invoke-Pnpm dev:ui
        }
        'preview' {
            Write-Stage 'Serving the built ui/dist (vite preview)'
            if (-not (Test-Path (Join-Path $RepoRoot 'frontend/dist'))) {
                throw "ui/dist not found. Run the 'web' stage first (build the admin)."
            }
            Invoke-Pnpm --filter '@paperclipai/ui' preview
        }
    }
}

# ----- driver ---------------------------------------------------------------

$started = Get-Date
Write-Host "Paperclip web admin - Windows build" -ForegroundColor White
Write-Host "Repo: $RepoRoot" -ForegroundColor DarkGray
Write-Host "Stage: $Stage | Run: $($Run.IsPresent) | RunMode: $RunMode | Port: $Port" -ForegroundColor DarkGray

Test-Prerequisites

switch ($Stage) {
    'check' { } # checks already ran above
    'install' { Invoke-Install }
    'web' {
        if (-not $SkipInstall) { Invoke-Install } else { Write-Warn 'Skipping install (-SkipInstall).' }
        Invoke-Web
    }
    'server' {
        if (-not $SkipInstall) { Invoke-Install } else { Write-Warn 'Skipping install (-SkipInstall).' }
        Invoke-ServerBuild
    }
    'run' { Invoke-RunStage }
    'all' {
        if (-not $SkipInstall) { Invoke-Install } else { Write-Warn 'Skipping install (-SkipInstall).' }
        Invoke-Web
    }
}

# Optional run after a build stage.
if ($Run -and $Stage -ne 'run') {
    Invoke-RunStage
}

$elapsed = (Get-Date) - $started
Write-Host ''
if ($Stage -eq 'run' -or $Run) {
    Write-Host ("Session ended after {0:mm\:ss}." -f $elapsed) -ForegroundColor Green
}
else {
    Write-Host ("Done in {0:mm\:ss}." -f $elapsed) -ForegroundColor Green
    Write-Host "Next: run the admin with  pwsh -File scripts/build-web-admin-windows.ps1 -Stage run -SkipInstall" -ForegroundColor DarkGray
}
