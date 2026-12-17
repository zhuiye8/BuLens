<#
.SYNOPSIS
  Launch a dedicated Shopping Chrome (or Edge fallback) bound strictly to 127.0.0.1:9333
  with an isolated persistent profile directory for BuyLens v2 MCP.
#>
param(
  [int]$Port = 9333,
  [string]$ProfileDir = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($ProfileDir)) {
  $ProfileDir = Join-Path $RepoRoot "data\chrome-profile"
}

New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null

$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)

$browserExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browserExe) {
  Write-Error "No Chrome or Edge executable found on this machine."
  exit 1
}

# Check if already listening on 127.0.0.1:$Port
try {
  $existing = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
  Write-Host "Shopping Chrome is already running on http://127.0.0.1:$Port ($($existing.Browser))"
  exit 0
} catch {
  # Not running yet; launch below
}

$argsList = @(
  "--remote-debugging-address=127.0.0.1",
  "--remote-debugging-port=$Port",
  "--user-data-dir=$ProfileDir",
  "--no-first-run",
  "--no-default-browser-check",
  "https://www.taobao.com/",
  "https://www.jd.com/"
)

Write-Host "Launching Shopping Browser: $browserExe"
Write-Host "CDP Endpoint (loopback only): http://127.0.0.1:$Port"
Write-Host "Persistent Profile Dir: $ProfileDir"
Start-Process -FilePath $browserExe -ArgumentList $argsList

Start-Sleep -Seconds 2
try {
  $ver = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 4
  Write-Host "Ready! Connected to $($ver.Browser). Please scan-login Taobao/Tmall and JD once in the opened window."
} catch {
  Write-Warning "Browser launched, waiting a moment for CDP port $Port to initialize."
}
