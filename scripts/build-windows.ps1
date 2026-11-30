#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Build the DeepSeek Harness repository on Windows: shared artifacts, the Web
    frontend, the Electron Desktop app, and (optionally) a packaged Windows
    Desktop installer.

.DESCRIPTION
    Orchestrates the existing package.json scripts in the right order so a fresh
    Windows checkout can be built end to end with one command. Each stage is the
    repository's own source of truth; this script only sequences them, checks
    prerequisites, and fails fast with readable output.

    Stages (controlled by -Stage):
        install   pnpm install (frozen lockfile unless -NoFrozenLockfile)
        build     pnpm run build        (build:artifacts + build:check)
        web       pnpm run build:web    (@deepseek-ai/dsh-web-frontend)
        desktop   pnpm run build:desktop (Electron main/renderer bundles)
        package   pnpm run package:desktop:win:x64* (Windows app, see -PackageMode)

    The default (-Stage all) runs install -> build -> web -> desktop. Packaging
    is OFF by default because a signed installer needs the EV token described in
    apps/desktop/windows-signing/README.md. Pass -Package to also produce a
    Windows build; unsigned/dir modes need no signing hardware.

.PARAMETER Stage
    Which stage to run. One of: all, install, build, web, desktop, package.
    Default: all.

.PARAMETER Package
    Also run the Windows Desktop packaging stage after a successful 'all' run.

.PARAMETER PackageMode
    How to package the Desktop app for Windows:
        dir       Unpacked directory, unsigned (fastest; good for local smoke). Default.
        unsigned  Full installer, unsigned (not eligible for release upload).
        signed    Full installer, signed (REQUIRES the EV token + .env.windows).

.PARAMETER NoFrozenLockfile
    Run 'pnpm install' without --frozen-lockfile (allows lockfile updates).

.PARAMETER SkipInstall
    Skip the dependency install stage (use when node_modules is already current).

.EXAMPLE
    pwsh -File scripts/build-windows.ps1
    Install deps and build artifacts + web + desktop.

.EXAMPLE
    pwsh -File scripts/build-windows.ps1 -Package
    Full build, then produce an unsigned unpacked Windows Desktop build.

.EXAMPLE
    pwsh -File scripts/build-windows.ps1 -Stage package -PackageMode unsigned -SkipInstall
    Only produce an unsigned Windows installer from an existing build.
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'install', 'build', 'web', 'desktop', 'package')]
    [string]$Stage = 'all',

    [switch]$Package,

    [ValidateSet('dir', 'unsigned', 'signed')]
    [string]$PackageMode = 'dir',

    [switch]$NoFrozenLockfile,

    [switch]$SkipInstall
)

# Fail fast on any error.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Repository root = parent of this script's directory.
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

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
# The repo pins pnpm via package.json "packageManager", which Corepack honors.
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
    throw "Neither 'pnpm' nor 'corepack' was found on PATH. Install Node >= 24.22.3 (ships Corepack) or pnpm 11.28.5."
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

# ----- prerequisite checks --------------------------------------------------

function Test-Prerequisites {
    Write-Stage 'Checking prerequisites'

    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        throw "Node.js was not found on PATH. Install Node >= 24.22.3 (or >= 26.13.1)."
    }
    $nodeVersion = (& node -v).TrimStart('v')
    $parsed = [version]($nodeVersion -replace '-.*$', '')
    Write-Ok "Node $nodeVersion"
    # Required: ^24.22.3 || >=26.13.1 (see package.json "engines").
    $ok = (($parsed.Major -eq 24) -and ($parsed -ge [version]'24.22.3')) -or ($parsed -ge [version]'26.13.1')
    if (-not $ok) {
        Write-Warn "Node $nodeVersion is below the required ^24.22.3 || >=26.13.1."
        Write-Warn "The build may still run, but upgrade Node if you hit engine errors."
    }

    Resolve-Pnpm

    # Git is used by several generators; warn (do not fail) if it is missing.
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Warn "git not found on PATH; some generators/gates may fail."
    }

    # Signed packaging needs PowerShell 7 (pwsh) and an EV token.
    if ($PackageMode -eq 'signed') {
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) {
            throw "Signed packaging requires PowerShell 7 (pwsh) on PATH. See apps/desktop/windows-signing/README.md."
        }
        if (-not (Test-Path (Join-Path $RepoRoot 'apps/desktop/.env.windows'))) {
            Write-Warn "apps/desktop/.env.windows not found; signed packaging needs signing credentials."
            Write-Warn "See apps/desktop/windows-signing/README.md."
        }
    }
}

# ----- stages ---------------------------------------------------------------

function Invoke-Install {
    Write-Stage 'Installing dependencies (pnpm install)'
    if ($NoFrozenLockfile) {
        Invoke-Pnpm install
    }
    else {
        Invoke-Pnpm install --frozen-lockfile
    }
    Write-Ok 'Dependencies installed.'
}

function Invoke-Build {
    Write-Stage 'Building shared artifacts (pnpm run build)'
    Invoke-Pnpm run build
    Write-Ok 'Artifacts built (build:artifacts + build:check).'
}

function Invoke-Web {
    Write-Stage 'Building Web frontend (pnpm run build:web)'
    Invoke-Pnpm run build:web
    Write-Ok 'Web frontend built.'
}

function Invoke-Desktop {
    Write-Stage 'Building Desktop app (pnpm run build:desktop)'
    Invoke-Pnpm run build:desktop
    Write-Ok 'Desktop bundles built.'
}

function Invoke-Package {
    Write-Stage "Packaging Windows Desktop app (mode: $PackageMode)"
    switch ($PackageMode) {
        'dir' { Invoke-Pnpm run package:desktop:win:x64:dir }
        'unsigned' { Invoke-Pnpm run package:desktop:win:x64:unsigned }
        'signed' { Invoke-Pnpm run package:desktop:win:x64 }
    }
    Write-Ok "Windows Desktop package produced (see apps/desktop/.desktop-build/)."
}

# ----- driver ---------------------------------------------------------------

$started = Get-Date
Write-Host "DeepSeek Harness - Windows build" -ForegroundColor White
Write-Host "Repo: $RepoRoot" -ForegroundColor DarkGray
Write-Host "Stage: $Stage | Package: $($Package.IsPresent) | PackageMode: $PackageMode" -ForegroundColor DarkGray

Test-Prerequisites

switch ($Stage) {
    'install' { Invoke-Install }
    'build' { Invoke-Build }
    'web' { Invoke-Web }
    'desktop' { Invoke-Desktop }
    'package' { Invoke-Package }
    'all' {
        if (-not $SkipInstall) { Invoke-Install } else { Write-Warn 'Skipping install (-SkipInstall).' }
        Invoke-Build
        Invoke-Web
        Invoke-Desktop
        if ($Package) { Invoke-Package }
    }
}

$elapsed = (Get-Date) - $started
Write-Host ''
Write-Host ("Done in {0:mm\:ss}." -f $elapsed) -ForegroundColor Green
