# Run in PowerShell 7 on a Windows x64 PC with Node 22.12+ and Python 3.10+.
# Check a local build or the portable ZIP and its matching checksum file.
[CmdletBinding()]
param(
    [Parameter(Mandatory, ParameterSetName='Build')][string] $ElectronArchive,
    [Parameter(Mandatory, ParameterSetName='Verify')][string] $PortableZip
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:PROCESSOR_ARCHITECTURE -ne "AMD64") {
    throw 'This check requires a Windows x64 host.'
}
$build = $PSCmdlet.ParameterSetName -eq 'Build'
if ($build) {
    $runtime = (Resolve-Path -LiteralPath $ElectronArchive).Path
} else {
    $archive = Get-Item -LiteralPath $PortableZip
    $checksum = (Get-Content -LiteralPath ($archive.FullName + '.sha256') -Raw).Trim().Split(' ')[0]
    if ($checksum -notmatch '^[0-9A-Fa-f]{64}$' -or
        (Get-FileHash -LiteralPath $archive.FullName -Algorithm SHA256).Hash -ne $checksum) {
        throw 'Portable ZIP SHA-256 mismatch.'
    }
}
$source = Split-Path -Parent $PSScriptRoot
$stage = Join-Path ([IO.Path]::GetTempPath()) ("Grav Bot Test " + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
Push-Location $source
try {
    if ($build) {
        python scripts/package_windows.py . $runtime $stage
        if ($LASTEXITCODE) { throw 'Packaging failed.' }
        $results = @(Get-ChildItem -LiteralPath $stage -Filter '*-Windows-x64.zip' -File)
        if ($results.Count -ne 1) { throw 'Expected one ZIP.' }
        $archive = $results[0]
    }
    $payload = Join-Path $stage 'Extracted preview'
    Expand-Archive -LiteralPath $archive.FullName -DestinationPath $payload
    $executable = Join-Path $payload 'Grav Bot Teams\Grav Bot Teams.exe'
    node scripts/verify-portable.cjs $executable
    if ($LASTEXITCODE) { throw 'The packaged application check failed.' }
    Write-Host 'Passed the x64 Windows launch check.'
} finally {
    Pop-Location
    Remove-Item -LiteralPath $stage -Force -Recurse
}
