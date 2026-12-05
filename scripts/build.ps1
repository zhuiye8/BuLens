$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

Write-Host "[1/4] Testing Go backend..."
if (Get-Command gcc -ErrorAction SilentlyContinue) {
  go test -race -count=1 ./...
} else {
  go test -count=1 ./...
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[2/4] Running offline golden anchor evals (min 25 cases)..."
go run ./cmd/buylens eval -min-cases 25
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[3/4] Building Web workbench (web/dist)..."
pnpm --dir web typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir web build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[4/4] Building Chrome/Edge MV3 extension & Go binary..."
pnpm --dir extension typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir extension build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

New-Item -ItemType Directory -Force -Path bin | Out-Null
go build -o bin/buylens.exe ./cmd/buylens
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Build complete:"
Write-Host "  - Server binary : bin/buylens.exe (serves web/dist on http://127.0.0.1:7788)"
Write-Host "  - MV3 extension : extension/.output/chrome-mv3"
