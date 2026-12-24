# Invoked as SYSTEM on Windows test host (`ryzen`) by scripts/e2e009-win.sh.
param(
    [Parameter(Mandatory = $true)][string]$StageDir,
    [Parameter(Mandatory = $true)][string]$CoordURL,
    [string]$Pattern = '^TestWinLane_(Defender|Minion|ChangeHalf)$',
    [string]$ChangeHalf = '1',
    [string]$TrustModes = '1',
    [string]$FleetTail = '1',
    [string]$UIFlow = '1',
    [string]$SopLabel = '',
    [string]$WinSkillsDir = '',
    [string]$DriverSkill = 'driver-e2e-app'
)

$ErrorActionPreference = 'Stop'
$logPath = Join-Path $StageDir 'e2e009-windows.txt'
$exitPath = Join-Path $StageDir 'exit.code'
$donePath = Join-Path $StageDir 'done.flag'
$code = 1

try {
    foreach ($nodeDir in @('D:\Program Files\nodejs', 'C:\Program Files\nodejs')) {
        if ((Test-Path $nodeDir) -and ($env:PATH -notlike "*$nodeDir*")) {
            $env:PATH = "$nodeDir;$env:PATH"
        }
    }

    $env:TRELLIS_E2E_ROLE = 'minion'
    $env:TRELLIS_E2E_MINION_OS = 'windows'
    $env:TRELLIS_E2E_CHANGE_HALF = $ChangeHalf
    $env:TRELLIS_E2E_TRUST_MODES = $TrustModes
    $env:TRELLIS_E2E_FLEET_TAIL = $FleetTail
    $env:TRELLIS_E2E_UI_FLOW = $UIFlow
    $env:TRELLIS_E2E_SOP_LABEL = $SopLabel
    if ($WinSkillsDir -ne '') {
        $env:TRELLIS_E2E_WIN_SKILLS_DIR = $WinSkillsDir
        $env:TRELLIS_E2E_DRIVER_SKILL = $DriverSkill
    }
    $env:TRELLIS_E2E_AUTHKEY_FILE = Join-Path $StageDir 'authkey'
    $env:TRELLIS_E2E_COORD_URL = $CoordURL
    $env:TRELLIS_E2E_COORD_TOKEN_FILE = Join-Path $StageDir 'coord-token'
    $env:TRELLIS_E2E_BIN_DIR = Join-Path $StageDir 'bin\windows-amd64'
    $env:TRELLIS_E2E_TRELLISD = Join-Path $StageDir 'bin\windows-amd64\trellisd.exe'
    $env:TRELLIS_E2E_BOOT = Join-Path $StageDir 'bin\windows-amd64\trellis-boot.exe'
    $env:TRELLIS_E2E_POLICY_DIR = Join-Path $StageDir 'policy'
    $env:TRELLIS_E2E_AUX_DIR = Join-Path $StageDir 'auxiliary'
    $env:TRELLIS_E2E_REPO_ROOT = $StageDir

    $releaseDir = Join-Path $StageDir 'release'
    if (Test-Path $releaseDir) {
        $env:TRELLIS_E2E_RELEASE_DIR = $releaseDir
    }
    $pubKeyFile = Join-Path $StageDir 'release-pubkey.txt'
    if (Test-Path $pubKeyFile) {
        $env:TRELLIS_RELEASE_PUBKEY_FILE = $pubKeyFile
    }

    $exe = Join-Path $StageDir 'e2e009.test.exe'
    # Native stderr must not become a terminating error (it would cut the run after the first line and lose
    # the test output), and the log must be plain UTF-8 text so it can be read back as is.
    $ErrorActionPreference = 'Continue'
    if ($env:USERNAME -eq "$env:COMPUTERNAME$") {
        # Under Task Scheduler as SYSTEM there is no console: send the test's output to files directly.
        $outFile = Join-Path $StageDir 'test.out'
        $errFile = Join-Path $StageDir 'test.err'
        $p = Start-Process -FilePath $exe -ArgumentList @('-test.v', '-test.count=1', '-test.timeout=45m', "-test.run=$Pattern") `
            -WorkingDirectory $StageDir -RedirectStandardOutput $outFile -RedirectStandardError $errFile -NoNewWindow -Wait -PassThru
        $code = $p.ExitCode
        (Get-Content -Raw -ErrorAction SilentlyContinue $outFile) + (Get-Content -Raw -ErrorAction SilentlyContinue $errFile) |
            Out-File -FilePath $logPath -Encoding utf8
    } else {
        & $exe '-test.v' '-test.count=1' '-test.timeout=45m' "-test.run=$Pattern" 2>&1 |
            ForEach-Object { "$_" } | Out-File -FilePath $logPath -Encoding utf8
        $code = $LASTEXITCODE
    }
}
catch {
    $_ | Out-String | Out-File -FilePath $logPath -Append -Encoding utf8
    $code = 1
}
finally {
    Set-Content -Path $exitPath -Value ([string]$code) -NoNewline -Encoding ascii
    Set-Content -Path $donePath -Value 'done' -NoNewline -Encoding ascii
}
exit $code
