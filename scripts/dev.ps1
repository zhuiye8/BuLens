$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

Write-Host "Starting BuyLens Go server on http://127.0.0.1:7788 ..."
Write-Host "Tip: run 'pnpm --dir web dev' in a second terminal for Vite HMR on http://127.0.0.1:5173"
go run ./cmd/buylens serve
