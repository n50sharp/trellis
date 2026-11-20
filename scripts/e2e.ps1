# Run the spec-002 end-to-end privileged acceptance suite on Windows (as LocalSystem
# or elevated Administrator) and save output to specs/002-m1-one-node/e2e-windows.txt.
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$CoreDir = Join-Path $Root 'core'
$OutFile = Join-Path $Root 'specs\002-m1-one-node\e2e-windows.txt'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

Push-Location $CoreDir
try {
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & go test -v -count=1 -tags 'e2e privileged' ./e2e/ 2>&1 | Tee-Object -FilePath $OutFile
  $rc = $LASTEXITCODE
  $ErrorActionPreference = $prevPref
  if ($rc -ne 0) {
    exit $rc
  }
} finally {
  Pop-Location
}
