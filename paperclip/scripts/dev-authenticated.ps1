#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Start the Paperclip dev server in AUTHENTICATED mode on this Windows box
    (login required at http://localhost:3100), bound to loopback only.

.DESCRIPTION
    `pnpm dev` runs through scripts/dev-runner.ts, which decides the deployment
    mode itself and does NOT read .env for it (or for the migration preflight's
    DATABASE_URL). So this launcher:
      1. loads paperclip/.env into the environment (DATABASE_URL, the auth
         secrets, the seed admin settings, the runner placeholder),
      2. tells the dev-runner to use authenticated + loopback via the npm_config
         flags it understands,
      3. runs `pnpm dev`.

    On first boot in a fresh/authenticated instance it seeds an admin account
    (default admin@paperclip.local / admin) that must change its password on the
    first sign-in. Sign in by typing just "admin".

.EXAMPLE
    pwsh -File scripts/dev-authenticated.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

# 1) Load .env (the dev-runner preflight does not) — KEY=VALUE lines, # comments.
$envFile = Join-Path $RepoRoot '.env'
if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
        $eq = $trimmed.IndexOf('=')
        if ($eq -lt 1) { continue }
        $key = $trimmed.Substring(0, $eq).Trim()
        $value = $trimmed.Substring($eq + 1).Trim()
        Set-Item -Path "Env:$key" -Value $value
    }
    Write-Host "Loaded $envFile" -ForegroundColor DarkGray
}
else {
    Write-Host ".env not found at $envFile — relying on existing environment." -ForegroundColor Yellow
}

# Sensible defaults if .env did not set them.
if (-not $env:DATABASE_URL) { $env:DATABASE_URL = 'postgres://paperclip:paperclip@localhost:5433/paperclip' }
if (-not $env:PAPERCLIP_RUNNER_BINARY) { $env:PAPERCLIP_RUNNER_BINARY = 'C:\pv\paperclip-runnerd.placeholder.exe' }

# 2) Ask the dev-runner for authenticated mode bound to loopback only.
$env:npm_config_authenticated_private = 'true'
$env:npm_config_bind = 'loopback'

# 3) Run the dev server (Ctrl+C to stop).
Write-Host 'Starting Paperclip (authenticated, loopback) at http://localhost:3100' -ForegroundColor Cyan
Write-Host 'Sign in with: admin / admin  (you will be asked to set a new password)' -ForegroundColor Cyan
pnpm dev
