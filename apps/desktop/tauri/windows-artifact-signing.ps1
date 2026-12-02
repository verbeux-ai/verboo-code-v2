$ErrorActionPreference = 'Stop'

$nodeExecutable = & node --print 'process.execPath'
if ($LASTEXITCODE -ne 0 -or $nodeExecutable -isnot [string] -or !(Test-Path -LiteralPath $nodeExecutable -PathType Leaf)) {
  throw 'Resolve a single installed Node executable for the signing command'
}

foreach ($name in 'AZURE_ARTIFACT_SIGNING_ENDPOINT', 'AZURE_ARTIFACT_SIGNING_ACCOUNT',
    'AZURE_ARTIFACT_SIGNING_PROFILE', 'AZURE_ARTIFACT_SIGNING_PUBLISHER') {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
    throw "Set $name in the windows-signing GitHub environment"
  }
}

$sdkBins = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
$signTool = Get-ChildItem -Path "$sdkBins/10.*/x64/signtool.exe" |
  Where-Object { [version]$_.Directory.Parent.Name -ge [version]'10.0.26100.0' } |
  Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
  Select-Object -First 1
if (!$signTool) { throw 'Install a Windows SDK with x64 SignTool 10.0.26100.0 or newer' }
$runtimes = dotnet --list-runtimes
if ($LASTEXITCODE -ne 0 -or !($runtimes -match '^Microsoft\.NETCore\.App 10\.')) {
  throw 'Install the x64 .NET 10 runtime for the Artifact Signing client'
}

$root = Join-Path $env:RUNNER_TEMP 'verboo-artifact-signing'
$archive = "$root.zip"
$url = 'https://api.nuget.org/v3-flatcontainer/microsoft.artifactsigning.client/1.0.151/microsoft.artifactsigning.client.1.0.151.nupkg'
Invoke-WebRequest -Uri $url -OutFile $archive -TimeoutSec 60
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne '35375a4bc4e1102da729fc3d8d9925f774c3baae6b8b7ff6398d948ca9ab0d8a') {
  throw 'Artifact Signing client package SHA-256 mismatch'
}
Expand-Archive -LiteralPath $archive -DestinationPath $root
$dlib = Join-Path $root 'bin/x64/Azure.CodeSigning.Dlib.dll'
if (!(Test-Path -LiteralPath $dlib -PathType Leaf)) { throw 'Missing x64 Artifact Signing dlib' }

$metadata = Join-Path $root 'metadata.json'
@{
  Endpoint = $env:AZURE_ARTIFACT_SIGNING_ENDPOINT
  CodeSigningAccountName = $env:AZURE_ARTIFACT_SIGNING_ACCOUNT
  CertificateProfileName = $env:AZURE_ARTIFACT_SIGNING_PROFILE
  CorrelationId = "github-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
  ExcludeCredentials = @(
    'EnvironmentCredential', 'ManagedIdentityCredential', 'WorkloadIdentityCredential',
    'SharedTokenCacheCredential', 'VisualStudioCredential', 'VisualStudioCodeCredential',
    'AzurePowerShellCredential', 'AzureDeveloperCliCredential', 'InteractiveBrowserCredential'
  )
} | ConvertTo-Json | Set-Content -LiteralPath $metadata

$config = Join-Path $root 'tauri.json'
@{
  bundle = @{
    windows = @{
      signCommand = @{
        cmd = $nodeExecutable
        args = @((Join-Path $PSScriptRoot 'windows-sign-artifact.mjs'), $signTool.FullName, $dlib, $metadata, '%1')
      }
    }
  }
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $config
"VERBOO_WINDOWS_ARTIFACT_SIGNING_CONFIG=$config" >> $env:GITHUB_ENV
