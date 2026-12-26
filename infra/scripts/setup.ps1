$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Write-Host "=== Hybrid AI Agent Control Room: Environment Setup ===" -ForegroundColor Cyan
Write-Host "Workspace Root: $RepoRoot"

$EnvFile = Join-Path $RepoRoot ".env"
$EnvExample = Join-Path $RepoRoot ".env.example"
if (-not (Test-Path $EnvFile)) {
    Copy-Item $EnvExample $EnvFile
    Write-Host "Created local .env from .env.example" -ForegroundColor Green
}

Push-Location (Join-Path $RepoRoot "services\agent-runtime")
try {
    Write-Host "Syncing Python Agent Runtime via uv..." -ForegroundColor Cyan
    uv sync --all-extras
    if ($LASTEXITCODE -ne 0) { throw "uv sync failed" }
} finally {
    Pop-Location
}

Push-Location (Join-Path $RepoRoot "apps\control-room")
try {
    Write-Host "Installing React Control Room dependencies via npm.cmd..." -ForegroundColor Cyan
    npm.cmd install
    if ($LASTEXITCODE -ne 0) { throw "npm.cmd install failed" }
} finally {
    Pop-Location
}

Push-Location (Join-Path $RepoRoot "services\control-plane")
try {
    Write-Host "Building Rust Control Plane..." -ForegroundColor Cyan
    cargo check --all-targets
    if ($LASTEXITCODE -ne 0) { throw "cargo check failed" }
} finally {
    Pop-Location
}

Write-Host "Setup complete." -ForegroundColor Green
