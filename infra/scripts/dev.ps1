$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Write-Host "=== Starting Hybrid AI Agent Control Room Services ===" -ForegroundColor Cyan

$DataDir = Join-Path $RepoRoot "data"
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }

if (Get-Command ollama -ErrorAction SilentlyContinue) {
    try {
        Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2 | Out-Null
        Write-Host "Local Ollama daemon already active on 127.0.0.1:11434" -ForegroundColor Green
    } catch {
        Write-Host "Starting local Ollama daemon..." -ForegroundColor Cyan
        Start-Process ollama -ArgumentList "serve" -WindowStyle Hidden
    }
}

Start-Process powershell -WorkingDirectory (Join-Path $RepoRoot "services\control-plane") -ArgumentList "-NoExit", "-Command", "cargo run"
Start-Process powershell -WorkingDirectory (Join-Path $RepoRoot "services\agent-runtime") -ArgumentList "-NoExit", "-Command", "uv run python -m app.main"
Start-Process powershell -WorkingDirectory (Join-Path $RepoRoot "apps\control-room") -ArgumentList "-NoExit", "-Command", "npm.cmd run dev"

Write-Host "Services launched:" -ForegroundColor Green
Write-Host "  Rust Control Plane : http://127.0.0.1:8080"
Write-Host "  Python Runtime     : http://127.0.0.1:8090"
Write-Host "  React Control Room : http://127.0.0.1:5173"
