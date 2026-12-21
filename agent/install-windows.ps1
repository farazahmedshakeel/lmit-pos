# SnS Pos - Printer Helper setup for Windows
# No technical steps. Double-click this file (or right-click > Run with PowerShell).
$ErrorActionPreference = 'Stop'
$AppUrl = 'https://sns-pos.obiz.workers.dev'
$AgentUrl = "$AppUrl/downloads/sns-print-agent.mjs"
$NodeZip = 'https://nodejs.org/dist/v22.11.0/node-v22.11.0-win-x64.zip'
$InstallDir = Join-Path $env:LOCALAPPDATA 'SnSPrintHelper'
$StateDir = Join-Path $env:LOCALAPPDATA 'SnSPrintHelperData'

Write-Host ''
Write-Host '  SnS Pos - Printer Helper' -ForegroundColor Cyan
Write-Host '  This lets SnS Pos print to network receipt printers on this computer.'
Write-Host '  It runs quietly in the background and starts with Windows.'
Write-Host ''

try {
  New-Item -ItemType Directory -Force -Path $InstallDir, $StateDir | Out-Null

  $nodeExe = Join-Path $InstallDir 'node.exe'
  if (-not (Test-Path $nodeExe)) {
    Write-Host '1/3  Getting the print engine...'
    $zip = Join-Path $env:TEMP 'sns-node.zip'
    Invoke-WebRequest -Uri $NodeZip -OutFile $zip -UseBasicParsing
    $tmp = Join-Path $env:TEMP 'sns-node-extract'
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    Expand-Archive -Path $zip -DestinationPath $tmp -Force
    $found = Get-ChildItem $tmp -Recurse -Filter node.exe | Select-Object -First 1
    if (-not $found) { throw 'The print engine could not be unpacked.' }
    Copy-Item $found.FullName $nodeExe -Force
    Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
  } else { Write-Host '1/3  Print engine is already installed.' }

  Write-Host '2/3  Getting the SnS printer helper...'
  $agentFile = Join-Path $InstallDir 'agent.mjs'
  Invoke-WebRequest -Uri $AgentUrl -OutFile $agentFile -UseBasicParsing

  $cfgFile = Join-Path $InstallDir 'config.json'
  $token = ''
  if (Test-Path $cfgFile) {
    try { $token = (Get-Content $cfgFile -Raw | ConvertFrom-Json).token } catch { }
  }
  if (-not $token -or $token.Length -lt 16) {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $token = ([BitConverter]::ToString($bytes) -replace '-', '').ToLower()
  }
  $origins = @($AppUrl)
  if ($env:SNS_POS_URL) { $origins += $env:SNS_POS_URL }
  $cfg = @{
    host = '127.0.0.1'; port = 17890; token = $token; allowedOrigins = $origins
    stateFile = (Join-Path $StateDir 'printed-jobs.json'); printerTimeoutMs = 8000
  } | ConvertTo-Json
  Set-Content -Path $cfgFile -Value $cfg -Encoding UTF8

  # A small launcher keeps the helper window hidden.
  $vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$InstallDir"
sh.Run """$nodeExe"" ""agent.mjs""", 0, False
"@
  Set-Content -Path (Join-Path $InstallDir 'run-hidden.vbs') -Value $vbs -Encoding ASCII

  Write-Host '3/3  Starting the helper with Windows...'
  $taskName = 'SnS Print Helper'
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $nodeExe } | Stop-Process -Force -ErrorAction SilentlyContinue
  $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$(Join-Path $InstallDir 'run-hidden.vbs')`"" -WorkingDirectory $InstallDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'SnS Pos background printing helper' -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName

  $ok = $false
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 500
    try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:17890/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch { }
  }
  Write-Host ''
  if ($ok) {
    Write-Host '  Ready. The printer helper is running.' -ForegroundColor Green
    Write-Host '  Go back to SnS Pos. It will connect by itself.'
  } else {
    Write-Host '  Installed, but the helper did not start yet.' -ForegroundColor Yellow
    Write-Host '  Restart the computer, or run this setup again.'
  }
  Start-Process $AppUrl
} catch {
  Write-Host ''
  Write-Host '  Setup could not finish.' -ForegroundColor Red
  Write-Host ("  Reason: " + $_.Exception.Message)
  Write-Host '  Check the internet connection, then run this file again.'
}
Write-Host ''
Read-Host 'Press Enter to close'
