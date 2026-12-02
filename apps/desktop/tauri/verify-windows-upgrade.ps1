param(
    [Parameter(Mandatory)] [string] $CandidateDirectory,
    [Parameter(Mandatory)] [string] $SourceSha,
    [Parameter(Mandatory)] [string] $BaselineTag
)

$ErrorActionPreference = 'Stop'

function Assert-Digest([string] $Path, [string] $Digest) {
    if ($Digest -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Digest) {
        throw "Installer digest does not match: $([IO.Path]::GetFileName($Path))"
    }
}

function Get-VerifiedPublisher([string] $Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
        throw "Invalid Authenticode signature or timestamp: $([IO.Path]::GetFileName($Path))"
    }
    return $signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
}

function Install-Desktop([string] $Installer, [string] $Destination) {
    # NSIS treats /D as the final argument and swallows the remaining path.
    $installed = Start-Process -FilePath $Installer -ArgumentList '/S', "/D=$Destination" -Wait -PassThru
    if ($installed.ExitCode -ne 0) { throw "Installer exited with code $($installed.ExitCode)" }
}

function Assert-DesktopOpens([string] $Application) {
    node (Join-Path $PSScriptRoot 'verify-installed-first-launch.mjs') $Application
    if ($LASTEXITCODE -ne 0) { throw 'The installed app did not mount its interface' }
}

$manifest = Get-Content (Join-Path $CandidateDirectory 'manifest-Windows-x64.json') -Raw | ConvertFrom-Json
$baselineVersion = $BaselineTag.Substring(1)
if ($manifest.source -cne $SourceSha -or $manifest.label -cne 'Windows-x64' -or
    $manifest.target -cne 'x86_64-pc-windows-msvc' -or $manifest.authenticodeVerified -ne $true -or
    $manifest.productVersion -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+-alpha\.[0-9]+$' -or
    $manifest.productVersion -ceq $baselineVersion) {
    throw 'Candidate manifest must identify the signed Windows x64 release build'
}

$candidateName = "Verboo-Code-v2-$($manifest.productVersion)-Windows-x64-Setup.exe"
$entry = @($manifest.installers | Where-Object { $_.name -ceq $candidateName })
if ($entry.Count -ne 1) { throw 'Expected the canonical Windows candidate installer' }
$candidate = (Resolve-Path (Join-Path $CandidateDirectory $candidateName)).Path
Assert-Digest $candidate $entry[0].sha256

$root = Join-Path $env:RUNNER_TEMP ('verboo-upgrade-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$destination = Join-Path $root 'install'
$profile = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'ai.verbeux.verboo-code'
$application = Join-Path $destination 'verboo-code-desktop.exe'
$uninstaller = Join-Path $destination 'uninstall.exe'
$baselineName = "Verboo-Code-v2-$baselineVersion-Windows-x64-Setup.exe"
$baseline = Join-Path $root $baselineName
$windows = Get-CimInstance Win32_OperatingSystem
Write-Host "Qualifying Windows x64 installer on $($windows.Caption) $($windows.Version)"
try {
    if (Test-Path -LiteralPath $profile) { throw 'Expected a fresh Windows application profile' }
    $release = gh api "repos/$env:GITHUB_REPOSITORY/releases/tags/$BaselineTag" | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $release.draft -ne $false) { throw 'Baseline release is unavailable' }
    $asset = @($release.assets | Where-Object { $_.name -ceq $baselineName })
    if ($asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:([a-f0-9]{64})$') {
        throw 'Published baseline installer digest is missing'
    }
    $baselineDigest = $Matches[1]
    gh release download $BaselineTag --repo $env:GITHUB_REPOSITORY --pattern $baselineName --dir $root
    if ($LASTEXITCODE -ne 0) { throw 'Could not download the baseline installer' }
    Assert-Digest $baseline $baselineDigest
    Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
    $publisher = Get-VerifiedPublisher $baseline
    if ((Get-VerifiedPublisher $candidate) -cne $publisher) { throw 'Installer publisher changed between versions' }

    Write-Host "Opening published $baselineVersion on a fresh profile"
    Install-Desktop $baseline $destination
    Assert-DesktopOpens $application
    $baselineBinary = (Get-FileHash -LiteralPath $application -Algorithm SHA256).Hash
    $hostProfile = Join-Path $profile 'home'
    if (!(Test-Path -LiteralPath $hostProfile -PathType Container)) { throw 'The baseline did not create its native Host profile' }
    $marker = Join-Path $hostProfile 'qa-upgrade-profile-marker.txt'
    $expected = [guid]::NewGuid().ToString('N')
    Set-Content -LiteralPath $marker -Value $expected

    Write-Host "Updating the same installation and profile to $($manifest.productVersion)"
    Install-Desktop $candidate $destination
    if ((Get-FileHash -LiteralPath $application -Algorithm SHA256).Hash -eq $baselineBinary) {
        throw 'The upgrade left the baseline executable installed'
    }
    foreach ($binary in @($application, $uninstaller, (Join-Path $destination 'native-host/verboo-browser-native-host.exe'))) {
        if ((Get-VerifiedPublisher $binary) -cne $publisher) { throw 'Unexpected installed publisher after upgrade' }
    }
    Assert-DesktopOpens $application
    Assert-DesktopOpens $application
    if ((Get-Content -LiteralPath $marker -Raw).Trim() -cne $expected) { throw 'The upgrade replaced the existing profile' }

    $runtime = Join-Path $destination 'runtime'
    $env:VERBOO_TEST_CLI_MANIFEST = Join-Path $runtime 'application/node_modules/@deepseek-ai/dsh/package.json'
    $env:VERBOO_TEST_HOST_MODULE = Join-Path $runtime 'host.mjs'
    & (Join-Path $runtime 'node.exe') --test --test-name-pattern 'serves authenticated application assets' (Join-Path $PSScriptRoot 'tests/host.test.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'The upgraded Host did not register Computer Use' }
    Write-Host 'Verified signed in-place upgrade, preserved profile, first launch, reopen and Computer Use registration'
} finally {
    if (Test-Path -LiteralPath $uninstaller -PathType Leaf) {
        Get-VerifiedPublisher $uninstaller | Out-Null
        $removed = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
        if ($removed.ExitCode -ne 0) { throw "Uninstaller exited with code $($removed.ExitCode)" }
    }
}
