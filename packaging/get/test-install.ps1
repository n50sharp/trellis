# T080 tests of install.ps1 (spec 007 design decisions 4, 5; scenario 2; E24-S01). Runs on pwsh (any OS) and
# Windows PowerShell 5.1, no Administrator, no network: parses install.ps1, dot-sources it to test the argument
# parser and the checksum functions, then runs the whole script with -From <fake bundle> -WhatIf.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$install = Join-Path $here 'install.ps1'
$script:failed = 0

function Check([bool]$Ok, [string]$What) {
    if ($Ok) { Write-Host "ok   $What" } else { Write-Host "FAIL $What"; $script:failed++ }
}

function Code-Of([scriptblock]$Block) {
    try { & $Block; return 0 } catch { if ($_.Exception.Message -match '^E(\d+): ') { return [int]$Matches[1] }; return -1 }
}

function New-JoinArg([hashtable]$Over) {
    $j = [ordered]@{
        v = 1; get_url = 'http://trellis-overlord-o.example:4443/get'; overlord_host = 'trellis-overlord-o'
        overlord_node_key = 'nodekey:00ff'; realm_id = 'r-test'; realm_pub = ('ab' * 32); epoch = 3
        sums_sha256 = ('0' * 64); invite = 'inv_SECRET-0123'; authkey = 'tskey-auth-kSECRET-ABC'; os = 'windows'
    }
    foreach ($k in $Over.Keys) { $j[$k] = $Over[$k] }
    $raw = [System.Text.Encoding]::UTF8.GetBytes(($j | ConvertTo-Json -Compress))
    return 't7.' + [Convert]::ToBase64String($raw).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# 1. It parses.
$tokens = $null; $errors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($install, [ref]$tokens, [ref]$errors)
Check ($errors.Count -eq 0) "install.ps1 parses ($($errors.Count) errors)"

# 2. Argument parser and checksum functions (dot-sourced: functions only, nothing runs).
. $install
$j = ConvertFrom-TrellisJoinArg (New-JoinArg @{ get_url = 'http://h:4443/get/' })
Check ($j.realm_id -eq 'r-test' -and $j.epoch -eq '3' -and $j.get_url -eq 'http://h:4443/get') 'join argument parsed'
Check ((Code-Of { ConvertFrom-TrellisJoinArg (New-JoinArg @{ v = 2 }) }) -eq 2) 'v 2 refused'
Check ((Code-Of { ConvertFrom-TrellisJoinArg ('t8.' + (New-JoinArg @{}).Substring(3)) }) -eq 2) 't8 refused'
Check ((Code-Of { ConvertFrom-TrellisJoinArg 'garbage' }) -eq 2) 'garbage refused'
Check ((Code-Of { ConvertFrom-TrellisJoinArg (New-JoinArg @{ os = 'linux' }) }) -eq 2) 'linux argument refused'
Check ((Code-Of { ConvertFrom-TrellisJoinArg (New-JoinArg @{ sums_sha256 = 'abc' }) }) -eq 2) 'bad sums_sha256 refused'
Check ((Code-Of { ConvertFrom-TrellisJoinArg (New-JoinArg @{ authkey = 'a"b' }) }) -eq 2) 'bad authkey refused'

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('t080-' + [guid]::NewGuid().ToString('N'))
$bundle = Join-Path $tmp 'get'
foreach ($d in 'windows-amd64', 'policy') { [void][System.IO.Directory]::CreateDirectory((Join-Path $bundle $d)) }
$files = @{ 'windows-amd64/trellisd.exe' = 'stub trellisd'; 'windows-amd64/trellis-boot.exe' = 'stub boot'; 'policy/default.cedar' = 'permit(principal, action, resource);' }
$lines = @()
foreach ($n in ($files.Keys | Sort-Object)) {
    $p = Join-Path $bundle ($n -replace '/', [System.IO.Path]::DirectorySeparatorChar)
    [System.IO.File]::WriteAllText($p, $files[$n])
    $lines += "$(Get-TrellisSha256 $p)  $n"
}
$sumsPath = Join-Path $bundle 'SHA256SUMS'
[System.IO.File]::WriteAllText($sumsPath, (($lines -join "`n") + "`n"))
$sumsSha = Get-TrellisSha256 $sumsPath
$sums = Read-TrellisSums $sumsPath $sumsSha
Check ($sums.Count -eq 3) 'SHA256SUMS read after its hash matched'
Check ((Code-Of { Read-TrellisSums $sumsPath ('1' * 64) }) -eq 5) 'SHA256SUMS with the wrong hash refused'
$boot = Join-Path $bundle 'windows-amd64/trellis-boot.exe'
Check ((Code-Of { Test-TrellisFile $sums 'windows-amd64/trellis-boot.exe' $boot }) -eq 0) 'file matching SHA256SUMS accepted'
$bad = Join-Path $tmp 'tampered.exe'
[System.IO.File]::WriteAllText($bad, 'stub boot!')
Check ((Code-Of { Test-TrellisFile $sums 'windows-amd64/trellis-boot.exe' $bad }) -eq 5) 'tampered file refused'
Check ((Code-Of { Test-TrellisFile $sums 'windows-amd64/other.exe' $boot }) -eq 5) 'unlisted file refused'
$cfg = Get-FleetConfig "[budget]`nmax = 3`n`n[fleet]`nenabled = false`n" 'C:\ProgramData\Trellis\core\fleetd\authkey'
Check ($cfg -eq "[budget]`nmax = 3`n`n[fleet]`nenabled = true`nauthkey_file = `"C:\\ProgramData\\Trellis\\core\\fleetd\\authkey`"`n") 'config keeps other tables, escapes the path'

# 3. The whole script with -WhatIf: checks every checksum, changes nothing.
$exe = (Get-Process -Id $PID).Path
$pd = Join-Path $tmp 'programdata'; $pf = Join-Path $tmp 'programfiles'
foreach ($d in $pd, $pf) { [void][System.IO.Directory]::CreateDirectory($d) }
$oldPD = $env:ProgramData; $oldPF = $env:ProgramFiles
$env:ProgramData = $pd; $env:ProgramFiles = $pf
try {
    $out = & $exe -NoProfile -File $install -From $bundle (New-JoinArg @{ sums_sha256 = $sumsSha }) -WhatIf 2>&1 | Out-String
    Check ($LASTEXITCODE -eq 0 -and $out -match 'checksums ok' -and $out -match 'What if') "-WhatIf install exits 0 ($LASTEXITCODE)"
    Check ($out -notmatch 'SECRET') 'auth key and invite never printed'
    & $exe -NoProfile -File $install -From $bundle (New-JoinArg @{ sums_sha256 = ('2' * 64) }) -WhatIf 2>&1 | Out-Null
    Check ($LASTEXITCODE -eq 5) "-WhatIf with a tampered SHA256SUMS exits 5 ($LASTEXITCODE)"
    & $exe -NoProfile -File $install (New-JoinArg @{ v = 9 }) -WhatIf 2>&1 | Out-Null
    Check ($LASTEXITCODE -eq 2) "unknown v exits 2 ($LASTEXITCODE)"
    & $exe -NoProfile -File $install -Uninstall -Purge -WhatIf 2>&1 | Out-Null
    Check ($LASTEXITCODE -eq 0) "-Uninstall -Purge -WhatIf exits 0 ($LASTEXITCODE)"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf).Count -eq 0) 'nothing written under ProgramData or Program Files'
} finally {
    $env:ProgramData = $oldPD; $env:ProgramFiles = $oldPF
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

if ($script:failed -gt 0) { Write-Host "$($script:failed) failed"; exit 1 }
Write-Host 'test-install.ps1: all passed'
exit 0
