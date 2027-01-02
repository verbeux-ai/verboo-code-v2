# Runs the desktop application on Windows, with windows.mjs in place of the Host
# and the interface. The log and the pictures stay in the directory of the test.
# Usage: windows.ps1 APPLICATION PROOF_DIRECTORY
param([Parameter(Mandatory)][string]$Application, [Parameter(Mandatory)][string]$Proof)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Proof | Out-Null
$Proof = (Resolve-Path -LiteralPath $Proof).Path
$scenario = Join-Path $PSScriptRoot 'windows.mjs'
$runtime = Join-Path $Proof 'runtime.json'
@{
  node = (Get-Command node).Source
  host = $scenario
  cliManifest = $scenario
  workingDirectory = $PSScriptRoot
  home = Join-Path $Proof 'home'
} | ConvertTo-Json | Set-Content -LiteralPath $runtime -Encoding utf8NoBOM
$env:VERBOO_PROOF = $Proof
$env:VERBOO_TAURI_RUNTIME_CONFIG = $runtime
$log = Join-Path $Proof 'application.log'
$process = Start-Process $Application -PassThru -NoNewWindow -RedirectStandardError $log -RedirectStandardOutput (Join-Path $Proof 'output.log')
$result = Join-Path $Proof 'result'
for ($left = 480; $left -gt 0 -and -not $process.HasExited -and -not (Test-Path -LiteralPath $result); $left--) { Start-Sleep -Milliseconds 250 }
Start-Sleep -Milliseconds 300
Get-Content -LiteralPath $log
if (-not $process.HasExited) { $process.Kill($true) }
if (-not (Test-Path -LiteralPath $result) -or (Get-Content -LiteralPath $result -Raw) -ne 'passed') { throw 'The application did not pass.' }
