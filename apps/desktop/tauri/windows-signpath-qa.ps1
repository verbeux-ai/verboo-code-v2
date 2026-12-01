param(
  [Parameter(Mandatory)]
  [ValidateSet('Export', 'Bundle', 'Verify')]
  [string] $Phase
)

$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'verboo-signpath-qa'
$target = 'x86_64-pc-windows-msvc'
$output = Join-Path $PSScriptRoot '../.desktop-build/tauri'
$release = Join-Path $output "target/$target/release"
$configPath = Join-Path $root 'tauri-signpath.json'
$nativeHostName = 'verboo-browser-native-host.exe'
$nativeHost = Join-Path $output "native-host/$nativeHostName"
$appName = 'verboo-code-desktop.exe'
$product = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json

function Assert-SignPathFile([string] $Path) {
  $file = Get-Item -LiteralPath $Path
  $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
  if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
      $signature.SignerCertificate.Thumbprint -ne $env:SIGNPATH_SIGNER_THUMBPRINT) {
    throw "Unexpected Authenticode signature, publisher or timestamp on $($file.Name)"
  }
  if ($file.VersionInfo.ProductName -cne $product.productName -or
      $file.VersionInfo.ProductVersion -cne $product.version -or
      $file.VersionInfo.FileVersion -cne $product.version) {
    throw "Unexpected Windows product name or version on $($file.Name)"
  }
  Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256
}

function Invoke-Bundler([string] $SigningPhase) {
  $env:SIGNPATH_QA_ROOT = $root
  $env:SIGNPATH_QA_APP = Join-Path $release $appName
  $env:SIGNPATH_QA_PHASE = $SigningPhase
  $env:TEMP = $env:TMP = Join-Path $root 'nsis-temp'
  if ($SigningPhase -eq 'export') {
    pnpm run build:desktop --skip-build --verbose --ci --target $target --bundles nsis --config $configPath
  } else {
    pnpm --filter @deepseek-ai/dsh-desktop exec tauri bundle --verbose --ci --target $target --bundles nsis --config $configPath
  }
  if ($LASTEXITCODE -ne 0) { throw "Tauri NSIS $SigningPhase failed with exit code $LASTEXITCODE" }
}

if ($Phase -eq 'Export') {
  if (Test-Path -LiteralPath $root) { throw 'The SignPath QA staging directory already exists' }
  foreach ($directory in 'unsigned-payload', 'unsigned-installer', 'embedded', 'nsis-temp') {
    New-Item -ItemType Directory -Path (Join-Path $root $directory) | Out-Null
  }
  @{
    bundle = @{
      createUpdaterArtifacts = $false
      windows = @{
        signCommand = @{
          cmd = 'node'
          args = @((Join-Path $PSScriptRoot 'windows-signpath-hook.mjs'), '%1')
        }
      }
    }
  } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $configPath
  Invoke-Bundler 'export'
  Copy-Item -LiteralPath $nativeHost -Destination (Join-Path $root "unsigned-payload/$nativeHostName")
  foreach ($name in $appName, 'uninstall.exe', $nativeHostName) {
    if (!(Test-Path -LiteralPath (Join-Path $root "unsigned-payload/$name") -PathType Leaf)) {
      throw "Tauri did not export $name for signing"
    }
  }
  exit 0
}

$payloadHashes = @{}
foreach ($name in $appName, 'uninstall.exe', $nativeHostName) {
  $payloadHashes[$name] = (Assert-SignPathFile (Join-Path $root "signed-payload/$name")).Hash
}

if ($Phase -eq 'Bundle') {
  Copy-Item -LiteralPath (Join-Path $root "signed-payload/$nativeHostName") -Destination $nativeHost
  $bundleDir = Join-Path $release 'bundle/nsis'
  $initial = @(Get-ChildItem -LiteralPath $bundleDir -File -Filter '*.exe')
  if ($initial.Count -ne 1) { throw 'Expected one initial NSIS installer' }
  Remove-Item -LiteralPath $initial[0].FullName
  Invoke-Bundler 'embed'
  foreach ($name in $appName, 'uninstall.exe') {
    if (!(Test-Path -LiteralPath (Join-Path $root "embedded/$name") -PathType Leaf)) {
      throw "Tauri did not embed signed $name"
    }
  }
  $installers = @(Get-ChildItem -LiteralPath $bundleDir -File -Filter '*.exe')
  if ($installers.Count -ne 1) { throw 'Expected one NSIS installer with signed payload' }
  Copy-Item -LiteralPath $installers[0].FullName -Destination (Join-Path $root 'unsigned-installer/installer.exe')
  exit 0
}

$installer = Join-Path $root 'signed-installer/installer.exe'
$installerHash = (Assert-SignPathFile $installer).Hash
$publisher = (Get-AuthenticodeSignature -LiteralPath $installer).SignerCertificate
$destination = Join-Path $env:RUNNER_TEMP ('verboo-install-' + [guid]::NewGuid().ToString('N'))
$uninstaller = Join-Path $destination 'uninstall.exe'
try {
  $installed = Start-Process -FilePath $installer -ArgumentList '/S', "/D=$destination" -Wait -PassThru
  if ($installed.ExitCode -ne 0) { throw "Windows installation failed with exit code $($installed.ExitCode)" }
  foreach ($relativePath in $appName, 'uninstall.exe', "native-host/$nativeHostName") {
    $installedHash = Assert-SignPathFile (Join-Path $destination $relativePath)
    if ($installedHash.Hash -ne $payloadHashes[(Split-Path -Leaf $relativePath)]) {
      throw "The installed $relativePath differs from the signed payload"
    }
  }
  $runtime = Join-Path $destination 'runtime'
  $env:VERBOO_TEST_CLI_MANIFEST = Join-Path $runtime 'application/node_modules/@deepseek-ai/dsh/package.json'
  $env:VERBOO_TEST_HOST_MODULE = Join-Path $runtime 'host.mjs'
  & (Join-Path $runtime 'node.exe') --test (Join-Path $PSScriptRoot 'tests/host.test.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Installed Windows profile smoke failed' }
} finally {
  if (Test-Path -LiteralPath $uninstaller -PathType Leaf) {
    $actual = Get-FileHash -LiteralPath $uninstaller -Algorithm SHA256
    if ($actual.Hash -eq $payloadHashes['uninstall.exe']) {
      $uninstalled = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
      if ($uninstalled.ExitCode -ne 0) { throw "Windows uninstallation failed with exit code $($uninstalled.ExitCode)" }
    }
  }
}

if (Test-Path -LiteralPath (Join-Path $destination $appName)) {
  throw 'Windows uninstallation left the desktop executable installed'
}
$artifact = Join-Path $root 'qa'
New-Item -ItemType Directory -Path $artifact | Out-Null
$installerName = "Verboo-Code-v2-$($product.version)-Windows-x64-Setup.exe"
Copy-Item -LiteralPath $installer -Destination (Join-Path $artifact $installerName)
@{
  source = $env:GITHUB_SHA
  version = $product.version
  publisher = @{ subject = $publisher.Subject; thumbprint = $publisher.Thumbprint }
  installer = @{ name = $installerName; sha256 = $installerHash }
  payloadSHA256 = $payloadHashes
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $artifact 'authenticode.json')
