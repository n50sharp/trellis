# Spike L1 measurement runner for Windows (docs/spec/03-architecture.md §3.5, §14).
# Runs from an unpacked kit directory or repo checkout with `go` and `node` on PATH.
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("trellis-l1-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir | Out-Null

Push-Location $ScriptDir
try {
    $env:CGO_ENABLED = "0"

    $StrippedBin = Join-Path $TempDir "probe-stripped.exe"
    $UnstrippedBin = Join-Path $TempDir "probe-unstripped.exe"
    $StrippedJson = Join-Path $TempDir "stripped.json"
    $UnstrippedJson = Join-Path $TempDir "unstripped.json"
    $NodeJson = Join-Path $TempDir "node.json"

    & go build -trimpath -ldflags "-s -w" -o $StrippedBin ./probe
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    & go build -trimpath -o $UnstrippedBin ./probe
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    $Utf8NoBom = New-Object System.Text.UTF8Encoding $false

    $StrippedOut = (& $StrippedBin) -join "`n"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    [System.IO.File]::WriteAllText($StrippedJson, $StrippedOut, $Utf8NoBom)

    $UnstrippedOut = (& $UnstrippedBin) -join "`n"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    [System.IO.File]::WriteAllText($UnstrippedJson, $UnstrippedOut, $Utf8NoBom)

    $NodeOut = (& node ./node-idle.mjs) -join "`n"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    [System.IO.File]::WriteAllText($NodeJson, $NodeOut, $Utf8NoBom)

    Get-Content $StrippedJson
    Get-Content $UnstrippedJson
    Get-Content $NodeJson

    & go run . -stripped $StrippedJson -unstripped $UnstrippedJson -node $NodeJson
    exit $LASTEXITCODE
}
finally {
    Pop-Location
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
