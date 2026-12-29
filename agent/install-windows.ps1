# SnS Print Agent installer for Windows.
# Run in PowerShell:  powershell -ExecutionPolicy Bypass -File install-windows.ps1
# Needs Node.js 18 or newer (https://nodejs.org). No admin rights required.
# Installs to %LOCALAPPDATA%\SnSPrintAgent, creates a random token, and starts
# the agent automatically at sign-in with a Scheduled Task.

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA 'SnSPrintAgent'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host 'Node.js was not found. Install Node.js 18 or newer from https://nodejs.org and run this script again.' -ForegroundColor Red
  exit 1
}

$app = Join-Path $dest 'app'
$agentDir = Join-Path $app 'agent'
New-Item -ItemType Directory -Force -Path $agentDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $app 'public\js') | Out-Null
Copy-Item (Join-Path $here 'sns-print-agent.mjs') (Join-Path $agentDir 'sns-print-agent.mjs') -Force
Copy-Item (Join-Path $here '..\public\js\escpos.js') (Join-Path $app 'public\js\escpos.js') -Force

$configPath = Join-Path $dest 'config.json'
if (-not (Test-Path $configPath)) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLower()
  $config = @{
    host = '127.0.0.1'
    port = 17890
    token = $token
    allowedOrigins = @('https://sns-pos.obiz.workers.dev', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://127.0.0.1:47821', 'http://localhost:47821', 'http://127.0.0.1:47822', 'http://localhost:47822', 'http://127.0.0.1:47823', 'http://localhost:47823')
    printerTimeoutMs = 8000
  } | ConvertTo-Json -Depth 4
  Set-Content -Path $configPath -Value $config -Encoding UTF8
}

$cmdPath = Join-Path $dest 'run-agent.cmd'
Set-Content -Path $cmdPath -Value "@echo off`r`n`"$($node.Source)`" `"$agentDir\sns-print-agent.mjs`" --config `"$configPath`"" -Encoding ASCII

$taskName = 'SnS Print Agent'
$action = New-ScheduledTaskAction -Execute $cmdPath -WorkingDirectory $dest
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -Hidden
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

$token = (Get-Content $configPath -Raw | ConvertFrom-Json).token
Write-Host ''
Write-Host 'SnS Print Agent installed and started.' -ForegroundColor Green
Write-Host "Install folder: $dest"
Write-Host ''
Write-Host 'Open SnS PoS > Settings > Devices > Printers > Print agent, and enter:' -ForegroundColor Yellow
Write-Host '  Address: http://127.0.0.1:17890'
Write-Host "  Token:   $token"
Write-Host ''
Write-Host 'Keep the token private. It stays on this PC and in the browser you pair.'
