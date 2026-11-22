# Run the spec-002 end-to-end privileged acceptance suite on Windows (as LocalSystem
# or elevated Administrator) and save output to specs/002-m1-one-node/e2e-windows.txt.
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$GoTags = & "$PSScriptRoot\go-tags.ps1"
$E2ETags = & "$PSScriptRoot\go-tags.ps1" e2e privileged
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
$env:GOFLAGS = (@($env:GOFLAGS, "-tags=$GoTags") | Where-Object { $_ }) -join ' '
$CoreDir = Join-Path $Root 'core'
$OutFile = Join-Path $Root 'specs\002-m1-one-node\e2e-windows.txt'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null

Push-Location $CoreDir
try {
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & go test -v -count=1 -tags $E2ETags ./e2e/ 2>&1 | Tee-Object -FilePath $OutFile
  $rc = $LASTEXITCODE
  $ErrorActionPreference = $prevPref
  if ($rc -ne 0) {
    exit $rc
  }
} finally {
  Pop-Location
}
