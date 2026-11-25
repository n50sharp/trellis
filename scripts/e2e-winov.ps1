# Windows side of scripts/e2e-winov.sh (T188). Run in an elevated PowerShell on the overlord host.
#   -Action Install   : install.ps1 -Overlord from the staged dist, then start the e2e coordinator in the background
#   -Action Teardown  : stop the coordinator, install.ps1 -Uninstall -Purge
param(
    [ValidateSet('Install', 'Teardown')][string]$Action = 'Install',
    [string]$StageDir = 'C:\ProgramData\trellis-e2e-winov',
    [int]$Port007 = 41997,   # e2e007 coordinator (the TestWinOv_ lane)
    [int]$Port006 = 41998,   # e2e006 coordinator (the S1 to S11 checks)
    [string]$OverlordHost = ''
)
$ErrorActionPreference = 'Stop'
$dist = Join-Path $StageDir 'release'
$ps1 = Join-Path $dist 'get\install.ps1'
if (-not (Test-Path $ps1)) { $ps1 = Join-Path $dist 'install.ps1' }
$pf = Join-Path $env:ProgramFiles 'Trellis\bin'

function Stop-Coord {
    Get-CimInstance Win32_Process -Filter "Name='e2e007.test.exe' or Name='e2e006.test.exe'" -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Action -eq 'Teardown') {
    Stop-Coord
    & powershell -NoProfile -ExecutionPolicy Bypass -File $ps1 -Uninstall -Purge
    exit 0
}

# The certificate step (docs/windows-permanent.md) must already be done on this host.
$authArgs = @()
if (Test-Path (Join-Path $StageDir 'authkey-overlord')) { $authArgs = @('-AuthKeyFile', (Join-Path $StageDir 'authkey-overlord')) }
& powershell -NoProfile -ExecutionPolicy Bypass -File $ps1 -Overlord -From $dist @authArgs
if ($LASTEXITCODE -ne 0) { throw "install.ps1 -Overlord failed ($LASTEXITCODE)" }

Stop-Coord
$env:TRELLIS_E2E_COORDINATOR = '1'
$env:TRELLIS_E2E_COORD_TOKEN_FILE = Join-Path $StageDir 'coord-token'
$env:TRELLIS_E2E_OVERLORD_AUTHKEY_FILE = Join-Path $StageDir 'authkey-overlord'
$env:TRELLIS_E2E_AUTHKEY_FILE = Join-Path $StageDir 'authkey'
$env:TRELLIS_E2E_TRELLISD_BIN = Join-Path $pf 'trellisd.exe'
$env:TRELLIS_E2E_REPO_ROOT = $StageDir
$env:TRELLIS_E2E_RELEASE_DIR = $dist
$env:TRELLIS_E2E_COORD_ATTACH_ADMIN = '\\.\pipe\trellis-core-admin'
$env:TRELLIS_E2E_COORD_ATTACH_STATE = Join-Path $env:ProgramData 'Trellis\core'
$env:TRELLIS_E2E_COORD_ATTACH_HOST = $OverlordHost
$env:TRELLIS_E2E_COORD_ATTACH_SERVICE = 'TrellisBoot'
foreach ($c in @(@('e2e007', $Port007), @('e2e006', $Port006))) {
    $env:TRELLIS_E2E_COORD_LISTEN = "0.0.0.0:$($c[1])"
    $log = Join-Path $StageDir "$($c[0]).coord.log"
    Start-Process -FilePath (Join-Path $StageDir "$($c[0]).test.exe") -WindowStyle Hidden `
        -RedirectStandardOutput $log -RedirectStandardError (Join-Path $StageDir "$($c[0]).coord.err")
    $ready = $false
    for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
        $ready = (Test-Path $log) -and (Select-String -Path $log -Pattern '^READY' -Quiet)
        if (-not $ready) { Start-Sleep -Milliseconds 500 }
    }
    if (-not $ready) { throw "$($c[0]) coordinator did not print READY" }
}
'coordinators ready'
