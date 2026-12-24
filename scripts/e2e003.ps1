# Run the spec-003 end-to-end privileged acceptance suite (core/e2e TestE2E003Acceptance: scenarios S1..S8
# of specs/003-m1-agent-thinks/spec.md) on Windows 11 AS LocalSystem (or elevated Administrator), antivirus
# on, and save the output to specs\003-m1-agent-thinks\e2e-windows.txt.
#
# Needs: Node 26 on PATH, the aux workspace installed (auxiliary\node_modules; installed offline from the lockfile
# if missing and pnpm is present).
# Env:
#   TRELLIS_E2E_TEST_EXE  prebuilt test exe (GOOS=windows go test -c -tags (scripts\go-tags.ps1 e2e privileged) ./e2e/); default: go test
#   TRELLIS_E2E_BIN_DIR   prebuilt trellisd.exe / trellis-boot.exe (needed when there is no Go toolchain)
#   TRELLIS_E2E_AUX_DIR   aux workspace with node_modules (default <repo>\auxiliary)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$GoTags = & "$PSScriptRoot\go-tags.ps1"
$E2ETags = & "$PSScriptRoot\go-tags.ps1" e2e privileged
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
$env:GOFLAGS = (@($env:GOFLAGS, "-tags=$GoTags") | Where-Object { $_ }) -join ' '
$CoreDir = Join-Path $Root 'core'
$OutFile = Join-Path $Root 'specs\003-m1-agent-thinks\e2e-windows.txt'
$Aux = if ($env:TRELLIS_E2E_AUX_DIR) { $env:TRELLIS_E2E_AUX_DIR } else { Join-Path $Root 'auxiliary' }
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
    & go test -v -count=1 -timeout 30m -tags $E2ETags -run $Run ./e2e/ 2>&1 | Tee-Object -FilePath $OutFile
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
}
$ErrorActionPreference = $prevPref
Write-Output "e2e003 exit $rc (output in $OutFile)"
exit $rc
