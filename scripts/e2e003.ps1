# Run the spec-003 end-to-end privileged acceptance suite (core/e2e TestE2E003Acceptance: scenarios S1..S8
# of specs/003-m1-agent-thinks/spec.md) on Windows 11 AS LocalSystem (or elevated Administrator), antivirus
# on, and save the output to specs\003-m1-agent-thinks\e2e-windows.txt.
#
# Needs: Node 26 on PATH, the aux workspace installed (aux\node_modules; installed offline from the lockfile
# if missing and pnpm is present).
# Env:
#   TRELLIS_E2E_TEST_EXE  prebuilt test exe (GOOS=windows go test -c -tags 'e2e privileged' ./e2e/); default: go test
#   TRELLIS_E2E_BIN_DIR   prebuilt trellisd.exe / trellis-boot.exe (needed when there is no Go toolchain)
#   TRELLIS_E2E_AUX_DIR   aux workspace with node_modules (default <repo>\aux)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$CoreDir = Join-Path $Root 'core'
$OutFile = Join-Path $Root 'specs\003-m1-agent-thinks\e2e-windows.txt'
$Aux = if ($env:TRELLIS_E2E_AUX_DIR) { $env:TRELLIS_E2E_AUX_DIR } else { Join-Path $Root 'aux' }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node (Node 26) must be on PATH: trellis-aux, trellis-agent and the trellis CLI run on it'
  exit 1
}
if (-not (Test-Path (Join-Path $Aux 'node_modules\.pnpm'))) {
  if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    Push-Location $Aux
    try { & pnpm install --frozen-lockfile --offline; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } } finally { Pop-Location }
  } else {
    Write-Error "$Aux\node_modules is missing and pnpm is not on PATH: install the aux workspace first"
    exit 1
  }
}

$Run = '^TestE2E003Acceptance$'
$prevPref = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
if ($env:TRELLIS_E2E_TEST_EXE) {
  Push-Location (Join-Path $CoreDir 'e2e')
  try {
    & $env:TRELLIS_E2E_TEST_EXE -test.v -test.count=1 -test.timeout 30m "-test.run=$Run" 2>&1 | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
} else {
  Push-Location $CoreDir
  try {
    & go test -v -count=1 -timeout 30m -tags 'e2e privileged' -run $Run ./e2e/ 2>&1 | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
}
$ErrorActionPreference = $prevPref
Write-Output "e2e003 exit $rc (output in $OutFile)"
exit $rc
