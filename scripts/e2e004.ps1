# Run the spec-004 end-to-end privileged acceptance suite (scenarios 1..9 of
# specs/004-m1-agent-remembers/spec.md) on Windows 11 as LocalSystem (or elevated Administrator),
# antivirus on, and save output to docs\e2e004-windows.txt (or $env:TRELLIS_E2E_OUT).
#
# Needs: Node 26 on PATH, auxiliary\node_modules installed (or pnpm for offline install), and prebuilt
# trellisd.exe + trellis-boot.exe in bin\windows-amd64\ or $env:TRELLIS_E2E_BIN_DIR.
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$GoTags = & "$PSScriptRoot\go-tags.ps1"
$OutFile = if ($env:TRELLIS_E2E_OUT) { $env:TRELLIS_E2E_OUT } else { Join-Path $Root 'docs\e2e004-windows.txt' }
$Aux = if ($env:TRELLIS_E2E_AUX_DIR) { $env:TRELLIS_E2E_AUX_DIR } else { Join-Path $Root 'auxiliary' }
$BinDir = if ($env:TRELLIS_E2E_BIN_DIR) { $env:TRELLIS_E2E_BIN_DIR } else { Join-Path $Root 'bin\windows-amd64' }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node (Node 26) must be on PATH'
  exit 1
}
if (-not (Test-Path (Join-Path $Aux 'node_modules\.pnpm'))) {
  if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    & cmd /c "cd /d `"$Aux`" && pnpm install --frozen-lockfile --offline"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } else {
    Write-Error "$Aux\node_modules is missing and pnpm is not on PATH"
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
$suiteTs = Join-Path $Root 'scripts\e2e004\suite.ts'
& node --no-warnings $suiteTs 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ } } | Tee-Object -FilePath $OutFile
$rc = $LASTEXITCODE
$ErrorActionPreference = $prevPref
Write-Output "e2e004 exit $rc (output in $OutFile)"
exit $rc
