$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Write-Host "=== Running Full Monorepo Quality Gates ===" -ForegroundColor Cyan

Push-Location (Join-Path $RepoRoot "services\control-plane")
try {
    Write-Host "[1/4] Rust Control Plane: fmt, clippy, build, test" -ForegroundColor Yellow
    cargo fmt --all -- --check
    if ($LASTEXITCODE -ne 0) { throw "cargo fmt check failed" }
    cargo clippy --all-targets --all-features -- -D warnings
    if ($LASTEXITCODE -ne 0) { throw "cargo clippy failed" }
    cargo build --bin control-plane
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
    cargo test
    if ($LASTEXITCODE -ne 0) { throw "cargo test failed" }
} finally {
    Pop-Location
}

Push-Location (Join-Path $RepoRoot "services\agent-runtime")
try {
    Write-Host "[2/4] Python Agent Runtime: ruff, unit & evaluation pytest" -ForegroundColor Yellow
    uv run ruff check . "..\..\tests"
    if ($LASTEXITCODE -ne 0) { throw "ruff check failed" }
    uv run pytest
    if ($LASTEXITCODE -ne 0) { throw "pytest failed" }

    Write-Host "[3/4] Cross-Service Contract & Live Multi-Process E2E Tests" -ForegroundColor Yellow
    uv run pytest -c pyproject.toml "..\..\tests\integration" "..\..\tests\e2e"
    if ($LASTEXITCODE -ne 0) { throw "E2E tests failed" }
} finally {
    Pop-Location
}

Push-Location (Join-Path $RepoRoot "apps\control-room")
try {
    Write-Host "[4/4] React Control Room: typecheck, lint, test, build" -ForegroundColor Yellow
    npm.cmd run typecheck
    if ($LASTEXITCODE -ne 0) { throw "typecheck failed" }
    npm.cmd run lint
    if ($LASTEXITCODE -ne 0) { throw "lint failed" }
    npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw "frontend tests failed" }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "frontend build failed" }
} finally {
    Pop-Location
}

Write-Host "All quality gates PASSED." -ForegroundColor Green
