# Run the spec-005 end-to-end privileged acceptance suite (scenarios 1..8 of
# specs/005-m1-agent-works-unattended/spec.md) on Windows 11 as LocalSystem (or elevated Administrator),
# antivirus on, and save output to docs\e2e005-windows.txt (or $env:TRELLIS_E2E_OUT).
#
# Needs: Node 26 on PATH, auxiliary\node_modules installed (or pnpm for offline install), and prebuilt
# trellisd.exe + trellis-boot.exe in bin\windows-amd64\ or $env:TRELLIS_E2E_BIN_DIR.
# Env:
#   TRELLIS_E2E_TEST_EXE  Prebuilt test exe (GOOS=windows go test -c -tags (scripts\go-tags.ps1 e2e privileged) ./e2e/e2e005)
#   TRELLIS_E2E_BIN_DIR   Prebuilt trellisd.exe + trellis-boot.exe
#   TRELLIS_E2E_AUX_DIR   Aux workspace with node_modules
param(
  [switch]$Dry
)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$GoTags = & "$PSScriptRoot\go-tags.ps1"
$E2ETags = & "$PSScriptRoot\go-tags.ps1" e2e privileged
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
$env:GOFLAGS = (@($env:GOFLAGS, "-tags=$GoTags") | Where-Object { $_ }) -join ' '
$OutFile = if ($env:TRELLIS_E2E_OUT) { $env:TRELLIS_E2E_OUT } else { Join-Path $Root 'docs\e2e005-windows.txt' }
$Aux = if ($env:TRELLIS_E2E_AUX_DIR) { $env:TRELLIS_E2E_AUX_DIR } else { Join-Path $Root 'auxiliary' }
$BinDir = if ($env:TRELLIS_E2E_BIN_DIR) { $env:TRELLIS_E2E_BIN_DIR } else { Join-Path $Root 'bin\windows-amd64' }
$Run = '^TestE2E005Acceptance$'

if ($Dry -or $env:TRELLIS_E2E_DRY -eq '1') {
  Write-Output "[dry-run] root=$Root"
  Write-Output "[dry-run] out=$OutFile"
  Write-Output "[dry-run] aux=$Aux"
  Write-Output "[dry-run] bin_dir=$BinDir"
  if ($env:TRELLIS_E2E_TEST_EXE) {
    Write-Output "[dry-run] cmd: $($env:TRELLIS_E2E_TEST_EXE) -test.v -test.count=1 -test.timeout 30m -test.run=$Run"
  } else {
    Write-Output "[dry-run] cmd: (cd $Root\core; go test -v -count=1 -timeout 30m -tags $E2ETags -run $Run ./e2e/e2e005)"
  }
  exit 0
}

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node (Node 26) must be on PATH'
  exit 1
}
if (-not (Test-Path (Join-Path $Aux 'node_modules\.pnpm'))) {
  # The host's `pnpm` shim can point at a missing node_modules/pnpm/pnpm.exe; prefer corepack.
  if (Get-Command corepack -ErrorAction SilentlyContinue) {
    & cmd /c "cd /d `"$Aux`" && corepack pnpm install --frozen-lockfile"
    if ($LASTEXITCODE -ne 0) { & cmd /c "cd /d `"$Aux`" && npx --yes pnpm@12 install --frozen-lockfile" }
  } elseif (Get-Command pnpm -ErrorAction SilentlyContinue) {
    & cmd /c "cd /d `"$Aux`" && pnpm install --frozen-lockfile --offline"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } else {
    Write-Error "$Aux\node_modules is missing and pnpm is not on PATH: install the aux workspace first"
    exit 1
  }
}

if (-not (Test-Path (Join-Path $BinDir 'trellisd.exe')) -or -not (Test-Path (Join-Path $BinDir 'trellis-boot.exe'))) {
  if (Get-Command go -ErrorAction SilentlyContinue) {
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    Push-Location (Join-Path $Root 'core')
    try {
      $env:CGO_ENABLED = '0'
      & go build -tags $GoTags -o "$BinDir\" ./cmd/trellisd ./cmd/trellis-boot
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally { Pop-Location }
  } else {
    Write-Error "trellisd.exe / trellis-boot.exe missing in $BinDir and go is not on PATH"
    exit 1
  }
}

$env:TRELLIS_E2E_BIN_DIR = $BinDir
$env:TRELLIS_E2E_AUX_DIR = $Aux

$prevPref = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
if ($env:TRELLIS_E2E_TEST_EXE) {
  Push-Location $Root
  try {
    # Pass argv as an array: PowerShell mangles inline -test.* tokens into a bare "-test".
    $testArgs = @('-test.v', '-test.count=1', '-test.timeout', '30m', "-test.run=$Run")
    & $env:TRELLIS_E2E_TEST_EXE $testArgs 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ } } | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
} else {
  Push-Location (Join-Path $Root 'core')
  try {
    & go test -v -count=1 -timeout 30m -tags $E2ETags -run $Run ./e2e/e2e005 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ } } | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
}
$ErrorActionPreference = $prevPref
Write-Output "e2e005 exit $rc (output in $OutFile)"
exit $rc
