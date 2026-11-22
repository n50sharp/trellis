# Run the spec-006 end-to-end privileged acceptance suite (scenarios 1..11 of
# specs/006-m2-the-fleet/spec.md) on Windows 11 as LocalSystem (or elevated Administrator),
# and save output to docs\e2e006-windows.txt (or $env:TRELLIS_E2E_OUT).
#
# Env:
#   TRELLIS_E2E_ROLE               minion (default) or overlord
#   TRELLIS_E2E_AUTHKEY_FILE       Path to tailnet auth key file (never printed)
#   TRELLIS_E2E_OVERLORD_HOST      Target overlord hostname
#   TRELLIS_E2E_PIN_FILE           Optional pre-exported realm pin file
#   TRELLIS_E2E_COORD_URL          Optional Linux overlord coordinator URL
#   TRELLIS_E2E_COORD_TOKEN_FILE   Optional bearer token file for coordinator
#   TRELLIS_E2E_TEST_EXE           Prebuilt test exe (GOOS=windows go test -c -tags (scripts\go-tags.ps1 e2e privileged) ./e2e/e2e006)
#   TRELLIS_E2E_BIN_DIR            Prebuilt trellisd.exe directory
#   TRELLIS_E2E_OUT                Output log path
param(
  [switch]$Dry,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs
)
$ErrorActionPreference = 'Stop'

$isDry = $Dry -or ($env:TRELLIS_E2E_DRY -eq '1')
foreach ($a in $ExtraArgs) {
  if ($a -eq '--dry' -or $a -eq '--dry-run') {
    $isDry = $true
  } else {
    Write-Error "unknown argument: $a"
    exit 2
  }
}

$Root = Split-Path -Parent $PSScriptRoot
$GoTags = & "$PSScriptRoot\go-tags.ps1"
$E2ETags = & "$PSScriptRoot\go-tags.ps1" e2e privileged
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
$env:GOFLAGS = (@($env:GOFLAGS, "-tags=$GoTags") | Where-Object { $_ }) -join ' '
$OutFile = if ($env:TRELLIS_E2E_OUT) { $env:TRELLIS_E2E_OUT } else { Join-Path $Root 'docs\e2e006-windows.txt' }
$BinDir = if ($env:TRELLIS_E2E_BIN_DIR) { $env:TRELLIS_E2E_BIN_DIR } else { Join-Path $Root 'bin\windows-amd64' }
$Role = if ($env:TRELLIS_E2E_ROLE) { $env:TRELLIS_E2E_ROLE } else { 'minion' }
$Run = '^TestS(0[1-9]|1[01])_'

if ($isDry) {
  Write-Output "[dry-run] root=$Root"
  Write-Output "[dry-run] out=$OutFile"
  Write-Output "[dry-run] role=$Role"
  Write-Output "[dry-run] bin_dir=$BinDir"
  Write-Output "[dry-run] authkey_file=$($env:TRELLIS_E2E_AUTHKEY_FILE)"
  Write-Output "[dry-run] overlord_host=$($env:TRELLIS_E2E_OVERLORD_HOST)"
  if ($env:TRELLIS_E2E_TEST_EXE) {
    Write-Output "[dry-run] cmd: $($env:TRELLIS_E2E_TEST_EXE) -test.v -test.count=1 -test.timeout 30m -test.run=$Run"
  } else {
    Write-Output "[dry-run] cmd: (cd $Root\core; go test -v -count=1 -timeout 30m -tags $E2ETags -run $Run ./e2e/e2e006)"
  }
  exit 0
}

if (-not $env:TRELLIS_E2E_AUTHKEY_FILE -or -not (Test-Path $env:TRELLIS_E2E_AUTHKEY_FILE)) {
  Write-Error 'TRELLIS_E2E_AUTHKEY_FILE must point to a readable auth key file'
  exit 1
}

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

if (-not (Test-Path (Join-Path $BinDir 'trellisd.exe'))) {
  if (Get-Command go -ErrorAction SilentlyContinue) {
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    Push-Location (Join-Path $Root 'core')
    try {
      $env:CGO_ENABLED = '0'
      & go build -tags $GoTags -o "$BinDir\" ./cmd/trellisd
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally { Pop-Location }
  } else {
    Write-Error "trellisd.exe missing in $BinDir and go is not on PATH"
    exit 1
  }
}

$env:TRELLIS_E2E_ROLE = $Role
$env:TRELLIS_E2E_BIN_DIR = $BinDir
$env:TRELLIS_E2E_REPO_ROOT = $Root

$prevPref = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
if ($env:TRELLIS_E2E_TEST_EXE) {
  Push-Location $Root
  try {
    $testArgs = @('-test.v', '-test.count=1', '-test.timeout', '30m', "-test.run=$Run")
    & $env:TRELLIS_E2E_TEST_EXE $testArgs 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ } } | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
} else {
  Push-Location (Join-Path $Root 'core')
  try {
    & go test -v -count=1 -timeout 30m -tags $E2ETags -run $Run ./e2e/e2e006 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ } } | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
}
$ErrorActionPreference = $prevPref
Write-Output "e2e006 exit $rc (output in $OutFile)"
exit $rc
