param([ValidateSet('Offline','Hardware','Sign')][string]$Action='Offline')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (![Environment]::Is64BitOperatingSystem) { throw 'Use 64-bit Windows.' }
$version = (Get-Content -Raw -LiteralPath '.\VERSION').Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unrecognized version' }
foreach ($entry in Get-Content -LiteralPath '.\SHA256SUMS.txt') {
    if ($entry -notmatch '^([a-fA-F0-9]{64})  (.+)$') { throw 'Invalid file list' }
    $file = $Matches[2]
    $expected = $Matches[1]
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw "Wrong file: $file. Extract a new copy." }
}
Write-Host "Files verified for PTZ Thief $version."
if ($Action -eq 'Sign') {
    $tool = (Get-Command signtool.exe -CommandType Application -ErrorAction Stop).Source
    Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } | Format-List Subject,Thumbprint,NotAfter
    $id = (Read-Host 'Enter the 40-character Windows signing certificate thumbprint').Trim()
    if ($id -notmatch '^[0-9a-fA-F]{40}$') { throw 'Invalid certificate thumbprint' }
    $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$id"
    if (!$cert.HasPrivateKey -or $cert.NotAfter -le (Get-Date)) { throw 'A current signing key is required' }
    $url = 'http://timestamp.digicert.com'
    $output = Join-Path $PSScriptRoot ('Signed-' + (Get-Date -Format yyyyMMdd-HHmmss))
    $null = New-Item -ItemType Directory -Path $output
    $desktop = Join-Path $output 'desktop'
    Copy-Item -Recurse -LiteralPath '.\signing' -Destination $desktop
    $app = Join-Path $desktop 'dist\PTZ Thief-win32-x64\PTZ Thief.exe'
    $setup = "PTZ-Thief-$version-Windows-x64-Setup.exe"
    function Sign-PTZBinary([string]$binary) {
        & $tool sign /fd SHA256 /sha1 $id /tr $url /td SHA256 $binary
        if ($LASTEXITCODE -ne 0) { throw "Signing failed for $binary" }
        & $tool verify /pa /v $binary
        if ($LASTEXITCODE -ne 0) { throw "Verification failed for $binary" }
    }
    Sign-PTZBinary $app
    $env:NSISDIR = (Resolve-Path -LiteralPath '.\nsis').Path
    $compiler = Join-Path $env:NSISDIR 'Bin\makensis.exe'
    $nsi = Join-Path $desktop 'scripts\installer.nsi'
    $directive = '!uninstfinalize ''"' + $tool + '" sign /fd SHA256 /sha1 ' + $id + ' /tr ' + $url + ' /td SHA256 "%1"'' = 0'
    Add-Content -LiteralPath $nsi -Encoding Ascii -Value ([Environment]::NewLine + $directive)
    & $compiler /V2 "/DVERSION=$version" "/DOUTPUT=$setup" $nsi
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed' }
    $installer = Join-Path $desktop "dist\$setup"
    Sign-PTZBinary $installer
    Move-Item -LiteralPath $installer -Destination $output
    $hash = (Get-FileHash -LiteralPath (Join-Path $output $setup) -Algorithm SHA256).Hash
    "$hash  $setup" | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding Ascii
    Write-Host "Signed installer in $output. Confirm the installed app and uninstaller signatures on a clean PC."
    return
}
if (Get-Process -Name 'PTZ Thief' -ErrorAction SilentlyContinue) { throw 'Quit PTZ Thief on this PC first.' }
$exe = Join-Path $env:LOCALAPPDATA 'Programs\PTZ Thief\PTZ Thief.exe'
if ($Action -eq 'Offline') {
    $exe = (Resolve-Path -LiteralPath '.\signing\dist\PTZ Thief-win32-x64\PTZ Thief.exe').Path
    $test = Join-Path ([IO.Path]::GetTempPath()) ('PTZ-check-' + [guid]::NewGuid())
    $options = '--self-check --user-data-dir="' + $test + '"'
} else {
    if (!(Test-Path -LiteralPath $exe)) { throw 'Install the included version and save your local rig profile first.' }
    $options = '--verify-rig'
}
$build = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
if ($build -ne $version -and $build -ne "$version.0") { throw 'Check PTZ Thief version.' }
$start = (Get-Date).AddSeconds(-1)
$process = Start-Process -FilePath $exe -ArgumentList $options -PassThru
if (!$process.WaitForExit(60000)) { throw 'Check timed out. Check that PTZ Thief closed before retrying.' }
$out = Join-Path $PSScriptRoot ("$Action-result.txt")
$summary = @("PTZ Thief $version", "Test $Action", "Windows $([Environment]::OSVersion.Version)", "Exit code $($process.ExitCode)")
if ($Action -eq 'Hardware') {
    $report = Join-Path $env:APPDATA 'PTZ Thief\Hardware-check.txt'
    if (!(Test-Path -LiteralPath $report) -or (Get-Item -LiteralPath $report).LastWriteTime -lt $start) { throw 'No fresh report. Save a rig, quit the app and stop any other bridge first.' }
    $summary += Get-Content -LiteralPath $report
}
$summary | Set-Content -LiteralPath $out -Encoding UTF8
$summary | Write-Host
if ($process.ExitCode -ne 0) { throw "Check failed. See $out" }
Write-Host "Check passed. Results are in $out"
