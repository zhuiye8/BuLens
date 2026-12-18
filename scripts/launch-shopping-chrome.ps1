<#
.SYNOPSIS
  Launch a dedicated Shopping Chrome (or Edge fallback) bound strictly to 127.0.0.1:9333
  with an isolated persistent profile directory for 拾度 · Curato (BuyLens v2) MCP.
#>
param(
  [ValidateRange(1024, 65535)]
  [int]$Port = 9333,
  [string]$ProfileDir = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$RepoRoot = Split-Path -Parent $ScriptDir
if ([string]::IsNullOrWhiteSpace($ProfileDir)) {
  $ProfileDir = Join-Path $RepoRoot "data\chrome-profile"
}
$ProfileDir = [System.IO.Path]::GetFullPath($ProfileDir)

New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null

$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:LocalAppData\Microsoft\Edge\Application\msedge.exe"
)

$browserExe = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $browserExe) {
  Write-Error "No Chrome or Edge executable found on this machine."
  exit 1
}

function Test-TcpPortOpen {
  param([string]$HostName, [int]$TargetPort, [int]$TimeoutMs = 400)
  $tcp = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $tcp.BeginConnect($HostName, $TargetPort, $null, $null)
    if ($iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
      $tcp.EndConnect($iar)
      return $true
    }
    return $false
  } catch {
    return $false
  } finally {
    $tcp.Close()
  }
}

# Check if CDP is already listening on 127.0.0.1:$Port
try {
  $existing = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 -UseBasicParsing
  Write-Host "Shopping Chrome is already running on http://127.0.0.1:$Port ($($existing.Browser))"
  exit 0
} catch {
  if (Test-TcpPortOpen -HostName "127.0.0.1" -TargetPort $Port) {
    Write-Error "Port 127.0.0.1:$Port is already in use by a non-CDP process. Free the port or pass -Port <otherPort>."
    exit 1
  }
}

# Explicitly quote --user-data-dir for Windows PowerShell 5.1 compatibility when path contains spaces
$argsList = @(
  "--remote-debugging-address=127.0.0.1",
  "--remote-debugging-port=$Port",
  "--user-data-dir=`"$ProfileDir`"",
  "--no-first-run",
  "--no-default-browser-check",
  "https://www.taobao.com/",
  "https://www.jd.com/"
)

Write-Host "Launching Shopping Browser: $browserExe"
Write-Host "CDP Endpoint (loopback only): http://127.0.0.1:$Port"
Write-Host "Persistent Profile Dir: $ProfileDir"
$proc = Start-Process -FilePath $browserExe -ArgumentList $argsList -PassThru

$ready = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $ver = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 -UseBasicParsing
    if ($ver -and $ver.Browser) {
      Write-Host "Ready! Connected to $($ver.Browser). Please scan-login Taobao/Tmall and JD once in the opened window."
      $ready = $true
      break
    }
  } catch {
    if ($proc -and $proc.HasExited) {
      # Note: Chromium launcher may hand off to an existing browser process for the same user-data-dir,
      # so continue polling briefly only if we haven't checked yet; after a few ticks fail fast.
      if ($i -ge 6) {
        break
      }
    }
  }
}

if (-not $ready) {
  Write-Error "Timed out waiting for Shopping Chrome CDP endpoint on http://127.0.0.1:$Port. Close any stale Chrome window using '$ProfileDir' and retry."
  exit 1
}
