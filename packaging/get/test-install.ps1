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
$kcfg = Set-TomlTable "[budget]`nmax = 3`n`n[fleet]`nenabled = false`nhostname = `"ryzen`"`nowner_login = `"o@x`"`nget_dir = `"old`"`n`n[pane]`nenabled = true`n" 'fleet' @('enabled = true', 'get_dir = "new"') -KeepOther
Check ($kcfg -eq "[budget]`nmax = 3`n`n[pane]`nenabled = true`n`n[fleet]`nenabled = true`nget_dir = `"new`"`nhostname = `"ryzen`"`nowner_login = `"o@x`"`n") 'overlord upgrade keeps hostname and owner_login in [fleet], replaces the keys it sets'
$pcfg = Set-PaneConfig "[fleet]`nenabled = true`n`n[pane]`nenabled = false`n" 'C:\Program Files\Trellis\browser\chrome-headless-shell-win64\chrome-headless-shell.exe' ('cd' * 32)
Check ($pcfg -eq "[fleet]`nenabled = true`n`n[pane]`nenabled = true`nchromium_path = `"C:\\Program Files\\Trellis\\browser\\chrome-headless-shell-win64\\chrome-headless-shell.exe`"`nchromium_sha256 = `"$('cd' * 32)`"`n") 'Set-PaneConfig writes [pane] and keeps [fleet]'

# 2b. H7: the overlord get folder keeps only the new .deb and the one installed before it (nothing else is touched).
$gd = Join-Path $tmp 'getdir'; $newFrom = Join-Path $tmp 'newfrom'
foreach ($d in $gd, $newFrom) { [void][System.IO.Directory]::CreateDirectory($d) }
foreach ($v in '0.8.0', '0.9.0', '0.10.0', '1.0.0', '1.1.0', '1.1.1') { [System.IO.File]::WriteAllText((Join-Path $gd "trellis_${v}_amd64.deb"), ('x' * 1048576)) }
foreach ($n in 'install.ps1', 'install.sh', 'SHA256SUMS', 'trellis_1.1.1_arm64.deb', 'notes.txt') { [System.IO.File]::WriteAllText((Join-Path $gd $n), "keep $n") }
[System.IO.File]::WriteAllText((Join-Path $newFrom 'trellis_1.2.0_amd64.deb'), ('x' * 1048576))
Copy-Item -LiteralPath (Join-Path $newFrom 'trellis_1.2.0_amd64.deb') -Destination $gd
$r = Remove-OldGetDebs $gd $newFrom
$left = @(Get-ChildItem -LiteralPath $gd -File | ForEach-Object { $_.Name } | Sort-Object)
Check ((($left | Where-Object { $_ -like 'trellis_*_amd64.deb' }) -join ',') -eq 'trellis_1.1.1_amd64.deb,trellis_1.2.0_amd64.deb') "get folder with 5 old debs + current keeps only current and previous ($($left -join ' '))"
Check ($r.Count -eq 5 -and $r.Bytes -eq 5242880 -and $r.Line -eq 'removed 5 old packages (5 MB)') "removal line says how many and how big ($($r.Line))"
Check (($left -contains 'install.ps1') -and ($left -contains 'install.sh') -and ($left -contains 'SHA256SUMS') -and ($left -contains 'trellis_1.1.1_arm64.deb') -and ($left -contains 'notes.txt')) 'install scripts, SHA256SUMS, other-arch debs and other files untouched'
Check ((Get-Content -LiteralPath (Join-Path $gd 'install.ps1') -Raw) -eq 'keep install.ps1') 'install.ps1 in the get folder not modified'
$r2 = Remove-OldGetDebs $gd $newFrom
Check ($r2.Count -eq 0 -and $r2.Line -eq $null) 'second run removes nothing and prints nothing'
$gd2 = Join-Path $tmp 'getdir2'; [void][System.IO.Directory]::CreateDirectory($gd2)
foreach ($v in '1.2.0', '1.9.0', '1.10.0') { [System.IO.File]::WriteAllText((Join-Path $gd2 "trellis_${v}_amd64.deb"), 'x') }
$r3 = Remove-OldGetDebs $gd2 $newFrom
Check ($r3.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $gd2 'trellis_1.10.0_amd64.deb')) -and (Test-Path -LiteralPath (Join-Path $gd2 'trellis_1.2.0_amd64.deb'))) 'versions compare as numbers (1.10.0 is newer than 1.9.0)'

# 2c. Agent part (system install): version rules, plan, installed version, stage. Each check reports FAIL (not abort) when a function is missing.
function Try-Check([string]$What, [scriptblock]$Block) {
    try { Check ([bool](& $Block)) $What } catch { Check $false "$What ($((($_.Exception.Message) -split "`r?`n")[0]))" }
}
foreach ($c in @(
        @('1.5.0', '1.5.0', 0), @('1.4.9', '1.5.0', -1), @('1.10.0', '1.9.0', 1), @('2.0.0', '1.99.99', 1), @('v1.5.0', '1.5.0', 0),
        @('1.5.0+b7', '1.5.0+b9', 0), @('1.5.0-rc.1', '1.5.0', -1), @('1.5.0', '1.5.0-rc.1', 1), @('1.5.0-rc.2', '1.5.0-rc.10', -1),
        @('1.5.0-alpha', '1.5.0-beta', -1), @('1.5.0-1', '1.5.0-alpha', -1), @('1.5.0-rc', '1.5.0-rc.1', -1))) {
    Try-Check "Compare-TrellisVersion $($c[0]) $($c[1]) is $($c[2])" { (Compare-TrellisVersion $c[0] $c[1]) -eq $c[2] }
}
foreach ($c in @(@('1.5.0', '', 'stage'), @('1.5.0', '1.4.0', 'stage'), @('1.5.0', '1.5.0', 'same'), @('1.5.0', '1.6.0', 'older'))) {
    Try-Check "Get-AgentPartPlan bundle $($c[0]) installed '$($c[1])' is $($c[2])" { (Get-AgentPartPlan $c[0] $c[1]) -ceq $c[2] }
}
# Windows PowerShell 5.1 under -File -WhatIf: Get-FileHash returns nothing; an empty local stand-in simulates that on any host.
$abc = Join-Path $tmp 'abc.txt'; [System.IO.File]::WriteAllText($abc, 'abc')
function Get-ShaWithoutFileHash([string]$Path) { function Get-FileHash { }; return Get-TrellisSha256 $Path }
Try-Check 'file hash does not use Get-FileHash (Windows PowerShell 5.1 returns nothing from it under -File -WhatIf)' { (Get-ShaWithoutFileHash $abc) -ceq 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }

# The dot-sourced $State and $ConfigDir are real user paths: point them at temp folders, restore after.
$oldState = $State; $oldConfigDir = $ConfigDir
try {
    $State = Join-Path $tmp 'av-state'
    $fake = Join-Path $tmp 'fake-trellisd.ps1'; $ran = Join-Path $tmp 'fake-ran.txt'
    function Set-Fake([string]$Out, [int]$Code) {
        [System.IO.File]::WriteAllText($fake, "[System.IO.File]::WriteAllText('$ran', (`$args -join ' '))`nWrite-Output '$Out'`nexit $Code`n")
    }
    $slots = '"slots":{"a":{"version":"1.5.0"},"b":{"version":"1.4.0"}}'
    Set-Fake "{`"release`":{`"current`":`"a`",$slots}}" 0
    Try-Check 'installed agent version: no state folder is none, trellisd not run' { $v = Get-InstalledAgentVersion $fake; $v -ceq '' -and -not (Test-Path -LiteralPath $ran) }
    [void][System.IO.Directory]::CreateDirectory($State)
    Try-Check 'installed agent version: current slot a, via ctl status --state-dir' { (Get-InstalledAgentVersion $fake) -ceq '1.5.0' -and [System.IO.File]::ReadAllText($ran) -ceq "ctl status --state-dir $State" }
    Set-Fake "{`"release`":{`"current`":`"b`",$slots}}" 0
    Try-Check 'installed agent version: current slot b' { (Get-InstalledAgentVersion $fake) -ceq '1.4.0' }
    Set-Fake '{"release":{"current":"","slots":{}}}' 0
    Try-Check 'installed agent version: no current slot is none' { (Get-InstalledAgentVersion $fake) -ceq '' }
    foreach ($c in @(@('{}', 1, 'a failing ctl status'), @('not json', 0, 'unreadable ctl status output'))) {
        Set-Fake $c[0] $c[1]
        Try-Check "installed agent version: $($c[2]) is E6 naming the agent part" {
            try { [void](Get-InstalledAgentVersion $fake); $false } catch { $_.Exception.Message -match '^E6: .*agent part' }
        }
    }

    $work = Join-Path $tmp 'ap-work'; [void][System.IO.Directory]::CreateDirectory($work)
    foreach ($n in 'aux-windows-amd64.tar', 'aux-windows-amd64.sig.json', 'owner-keys.json') { [System.IO.File]::WriteAllText((Join-Path $work $n), "stub $n") }
    # Runs Install-AgentPart with fake Invoke-Trellisd and Start-Service (defined here, gone when the block returns).
    function Run-AgentPart([string]$Plan, [bool]$Had, [int]$Rc, [string]$Config) {
        function Invoke-Trellisd { $script:staged += @($args -join ' '); $global:LASTEXITCODE = $Rc }
        function Start-Service([string]$Name) { $script:started += @($Name) }
        $script:staged = @(); $script:started = @(); $script:err = ''
        $script:ConfigDir = $Config
        try { Install-AgentPart $Plan $work $Had | Out-Null } catch { $script:err = $_.Exception.Message }
        if ($script:err -ne '' -and $script:err -notmatch '^E\d+: ') { throw $script:err }
    }
    $want = "ctl stage $(Join-TrellisPath $work 'aux-windows-amd64.tar') $(Join-TrellisPath $work 'aux-windows-amd64.sig.json') --activate --state-dir $State --owner-keys $(Join-TrellisPath $work 'owner-keys.json')"
    function New-Cfg([string]$Name) { $d = Join-Path $tmp $Name; [void][System.IO.Directory]::CreateDirectory($d); return $d }
    function Test-Keys([string]$Dir) { $p = Join-Path $Dir 'owner-keys.json'; return (Test-Path -LiteralPath $p) -and [System.IO.File]::ReadAllText($p) -ceq 'stub owner-keys.json' }
    Try-Check 'Install-AgentPart stage: one ctl stage of the work files, then owner-keys.json installed' {
        $c = New-Cfg 'ap-stage'; Run-AgentPart 'stage' $true 0 $c
        $script:err -eq '' -and $script:staged.Count -eq 1 -and $script:staged[0] -ceq $want -and (Test-Keys $c) -and $script:started.Count -eq 0
    }
    Try-Check 'Install-AgentPart same: no ctl stage, owner-keys.json still installed' {
        $c = New-Cfg 'ap-same'; Run-AgentPart 'same' $true 0 $c
        $script:err -eq '' -and $script:staged.Count -eq 0 -and (Test-Keys $c) -and $script:started.Count -eq 0
    }
    foreach ($had in $true, $false) {
        Try-Check "Install-AgentPart refused stage (had service $had): E6 agent part, restart only when it had one" {
            $c = New-Cfg "ap-refused-$had"; Run-AgentPart 'stage' $had 1 $c
            $script:err -match '^E6: .*agent part' -and (($script:started -join ',') -ceq $(if ($had) { $ServiceName } else { '' })) -and -not (Test-Keys $c)
        }
        Try-Check "Install-AgentPart failed owner-keys copy (had service $had): E6 agent part, restart only when it had one" {
            Run-AgentPart 'same' $had 0 (Join-Path $tmp 'ap-nodir/missing')
            $script:err -match '^E6: .*agent part' -and (($script:started -join ',') -ceq $(if ($had) { $ServiceName } else { '' }))
        }
    }
} finally { $State = $oldState; $ConfigDir = $oldConfigDir }

# 3. The whole script with -WhatIf and -Check: checks every checksum, changes nothing.
$exe = (Get-Process -Id $PID).Path
$pd = Join-Path $tmp 'programdata'; $pf = Join-Path $tmp 'programfiles'
foreach ($d in $pd, $pf) { [void][System.IO.Directory]::CreateDirectory($d) }
$oldPD = $env:ProgramData; $oldPF = $env:ProgramFiles; $oldLA = $env:LOCALAPPDATA
$la = Join-Path $tmp 'localappdata'; [void][System.IO.Directory]::CreateDirectory($la)
$env:LOCALAPPDATA = $la
$oldBS = $env:TRELLIS_BROWSER_SHA256; $oldBBS = $env:TRELLIS_BROWSER_BIN_SHA256
$env:ProgramData = $pd; $env:ProgramFiles = $pf
try {
    # 3a. Agent part: the system install stops, before any change, when the agent part cannot be installed.
    function New-AgentBundle([string]$Name) {
        $d = Join-Path $tmp $Name
        Copy-Item -LiteralPath $bundle -Destination $d -Recurse
        $add = ''
        foreach ($f in @(@('aux-windows-amd64.tar', 'stub tar'), @('aux-windows-amd64.sig.json', '{"version":"1.5.0"}'), @('owner-keys.json', '[]'))) {
            $p = Join-Path $d $f[0]
            [System.IO.File]::WriteAllText($p, $f[1])
            $add += "$(Get-TrellisSha256 $p)  $($f[0])`n"
        }
        $s = Join-Path $d 'SHA256SUMS'
        [System.IO.File]::AppendAllText($s, $add)
        return @{ Dir = $d; Arg = (New-JoinArg @{ sums_sha256 = (Get-TrellisSha256 $s) }) }
    }
    function Run-Exe([string[]]$A) {
        $ErrorActionPreference = 'Continue'   # 5.1: native stderr through 2>&1 must not throw
        $o = & $exe -NoProfile @A 2>&1 | ForEach-Object { "$_" } | Out-String
        return @{ Code = $LASTEXITCODE; Out = $o }
    }
    function Run-Install($B, [string[]]$More) { return Run-Exe (@('-File', $install, '-From', $B.Dir, $B.Arg, '-WhatIf') + $More) }
    $full = New-AgentBundle 'agent-full'
    $noTar = New-AgentBundle 'agent-notar'; Remove-Item -LiteralPath (Join-Path $noTar.Dir 'aux-windows-amd64.tar')
    $badTar = New-AgentBundle 'agent-badtar'; [System.IO.File]::WriteAllText((Join-Path $badTar.Dir 'aux-windows-amd64.tar'), 'tampered')

    $r = Run-Install $noTar @('-Mode', 'system')
    Check ($r.Code -ne 0 -and $r.Out -match 'agent part') "MAIN: system install with a listed but missing agent tar stops and names the agent part (exit $($r.Code))"
    Check ($r.Code -eq 4) "missing agent tar exits 4 ($($r.Code))"
    $r = Run-Install $noTar @('-Mode', 'system', '-CoreOnly')
    Check ($r.Code -eq 0 -and $r.Out -match 'core-only install') "-CoreOnly with the same bundle exits 0 and says core-only install ($($r.Code))"
    $r = Run-Install $noTar @('-Mode', 'user')
    Check ($r.Code -eq 0 -and @($r.Out -split "`r?`n" | Where-Object { $_ -match 'core-only install' }).Count -eq 1) "-Mode user with the same bundle exits 0 with one core-only line ($($r.Code))"
    $r = Run-Install @{ Dir = $bundle; Arg = (New-JoinArg @{ sums_sha256 = $sumsSha }) } @('-Mode', 'system')
    Check ($r.Code -eq 5 -and $r.Out -match 'agent part') "agent files not in SHA256SUMS exit 5 ($($r.Code))"
    $r = Run-Install $badTar @('-Mode', 'system')
    Check ($r.Code -eq 5 -and $r.Out -match 'agent part') "agent tar with a wrong checksum exits 5 ($($r.Code))"
    $r = Run-Install $full @('-Mode', 'system')
    Check ($r.Code -eq 0 -and $r.Out -match 'agent part: version 1\.5\.0 will be installed') "complete bundle plans agent part 1.5.0 ($($r.Code))"

    # Installed version faked through a wrapper that dot-sources install.ps1 and replaces Get-InstalledAgentVersion.
    $wrap = Join-Path $tmp 'wrap.ps1'
    [System.IO.File]::WriteAllText($wrap, ((@(
        '[CmdletBinding(SupportsShouldProcess = $true)]'
        'param([string]$TInstall, [string]$TBundle, [string]$TArg, [string]$TVersion)'
        '. $TInstall -Mode system -From $TBundle $TArg'
        'function Get-InstalledAgentVersion([string]$Trellisd) { return $TVersion }'
        'try { $code = @(Install-Trellis)[-1]; exit ([int]$code) }'
        'catch {'
        '    $m = $_.Exception.Message'
        '    if ($m -match ''^E(\d+): (.*)'') { [Console]::Error.WriteLine($Matches[2]); exit ([int]$Matches[1]) }'
        '    [Console]::Error.WriteLine($m); exit 70'
        '}'
    ) -join "`n") + "`n"))
    function Run-Wrap([string]$Version) { return Run-Exe @('-File', $wrap, '-TInstall', $install, '-TBundle', $full.Dir, '-TArg', $full.Arg, '-TVersion', $Version, '-WhatIf') }
    $r = Run-Wrap '1.5.0'
    Check ($r.Code -eq 0 -and $r.Out -match 'What if' -and $r.Out -match 'agent part: already at 1\.5\.0' -and $r.Out -notmatch 'will be installed') "same installed version plans no staging ($($r.Code))"
    $r = Run-Wrap '1.6.0'
    Check ($r.Code -eq 6 -and $r.Out -match 'agent part' -and $r.Out -match 'older' -and $r.Out -match '1\.5\.0' -and $r.Out -match '1\.6\.0') "bundle older than the installed agent part is refused with 6 ($($r.Code))"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf, $la).Count -eq 0) 'agent part -WhatIf runs write nothing under ProgramData, Program Files or LOCALAPPDATA'

    $r = Run-Exe @('-File', $install, '-From', $bundle, (New-JoinArg @{ sums_sha256 = $sumsSha }), '-CoreOnly', '-WhatIf')
    $out = $r.Out
    Check ($r.Code -eq 0 -and $out -match 'checksums ok' -and $out -match 'skipping' -and $out -match 'What if') "-WhatIf install without browser zip skips browser and exits 0 ($($r.Code))"
    Check ($out -notmatch 'SECRET') 'auth key and invite never printed'
    $r = Run-Exe @('-File', $install, '-From', $bundle, (New-JoinArg @{ sums_sha256 = ('2' * 64) }), '-CoreOnly', '-WhatIf')
    Check ($r.Code -eq 5) "-WhatIf with a tampered SHA256SUMS exits 5 ($($r.Code))"
    $r = Run-Exe @('-File', $install, (New-JoinArg @{ v = 9 }), '-WhatIf')
    Check ($r.Code -eq 2) "unknown v exits 2 ($($r.Code))"
    $r = Run-Exe @('-File', $install, '-Uninstall', '-Purge', '-WhatIf')
    Check ($r.Code -eq 0) "-Uninstall -Purge -WhatIf exits 0 ($($r.Code))"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf, $la).Count -eq 0) 'nothing written under ProgramData, Program Files or LOCALAPPDATA'
    # R33: user mode is the default; -Mode system is the Administrator install and is refused without admin outside -WhatIf.
    $r = Run-Exe @('-File', $install, '-From', $bundle, (New-JoinArg @{ sums_sha256 = $sumsSha }), '-Mode', 'user', '-WhatIf')
    $outU = $r.Out
    Check ($r.Code -eq 0 -and $outU -match 'user mode' -and $outU -match 'logon task') "-Mode user -WhatIf exits 0 and names the logon task ($($r.Code))"
    $r = Run-Exe @('-File', $install, '-From', $bundle, (New-JoinArg @{ sums_sha256 = $sumsSha }), '-Mode', 'system', '-CoreOnly', '-WhatIf')
    $outS = $r.Out
    Check ($r.Code -eq 0 -and $outS -match 'system mode') "-Mode system -WhatIf exits 0 ($($r.Code))"
    $r = Run-Exe @('-File', $install, '-Mode', 'root', '-Check')
    Check ($r.Code -ne 0) '-Mode root refused'

    # 4. Browser zip cases (-From fake bundle, -WhatIf).
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $bundleB = Join-Path $tmp 'get-browser'
    Copy-Item -LiteralPath $bundle -Destination $bundleB -Recurse
    $bStage = Join-Path $tmp 'browser-stage'
    $bDir = Join-Path $bStage 'chrome-headless-shell-win64'
    [void][System.IO.Directory]::CreateDirectory($bDir)
    $bExe = Join-Path $bDir 'chrome-headless-shell.exe'
    [System.IO.File]::WriteAllText($bExe, 'stub chrome-headless-shell')
    $bBinSha = Get-TrellisSha256 $bExe
    $bZip = Join-Path $bundleB 'chrome-headless-shell-win64.zip'
    [System.IO.Compression.ZipFile]::CreateFromDirectory($bStage, $bZip)
    $bZipSha = Get-TrellisSha256 $bZip
    $bSumsPath = Join-Path $bundleB 'SHA256SUMS'
    [System.IO.File]::AppendAllText($bSumsPath, "$bZipSha  chrome-headless-shell-win64.zip`n")
    $bSumsSha = Get-TrellisSha256 $bSumsPath

    $env:TRELLIS_BROWSER_SHA256 = ''; $env:TRELLIS_BROWSER_BIN_SHA256 = ''
    $r = Run-Exe @('-File', $install, '-From', $bundleB, (New-JoinArg @{ sums_sha256 = $bSumsSha }), '-CoreOnly', '-WhatIf')
    Check ($r.Code -eq 5) "browser zip with unpinned sha256 refused with 5 ($($r.Code))"

    $env:TRELLIS_BROWSER_SHA256 = $bZipSha; $env:TRELLIS_BROWSER_BIN_SHA256 = $bBinSha
    $r = Run-Exe @('-File', $install, '-From', $bundleB, (New-JoinArg @{ sums_sha256 = $bSumsSha }), '-CoreOnly', '-WhatIf')
    $outB = $r.Out
    Check ($r.Code -eq 0 -and $outB -match 'browser ok' -and $outB -match 'What if') "-WhatIf with valid browser zip exits 0 ($($r.Code))"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf, $la).Count -eq 0) 'browser -WhatIf writes nothing under ProgramData, Program Files or LOCALAPPDATA'

    $env:TRELLIS_BROWSER_SHA256 = $bZipSha; $env:TRELLIS_BROWSER_BIN_SHA256 = ('3' * 64)
    $r = Run-Exe @('-File', $install, '-From', $bundleB, (New-JoinArg @{ sums_sha256 = $bSumsSha }), '-CoreOnly', '-WhatIf')
    Check ($r.Code -eq 5) "tampered browser binary_sha256 refused with 5 ($($r.Code))"

    # 4b. T143: the installer registers the TrellisBoot service (no PowerShell cmdlets needed to check this).
    $psText = [System.IO.File]::ReadAllText($install)
    Check ($psText -match 'boot install --bin-dir' -and $psText -match 'Start-Service') 'install.ps1 installs and starts the TrellisBoot service'
    Check ($psText -match 'Remove-OldBootTask' -and $psText -match 'Stop-BootService') 'install.ps1 migrates the old boot task and stops the service for an upgrade'
    Check ($psText -match "boot.exe' ?uninstall|\`$bootExe uninstall") 'install.ps1 -Uninstall deletes the service'

    # 4c. R33: user mode needs no admin and uses a per-user logon task, never the service or SYSTEM.
    Check ($psText -match "Mode -eq 'user'" -and $psText -match "'--mode', 'user'" -and $psText -match 'TrellisBoot-User') 'install.ps1 has the user mode with a per-user logon task'
    Check ($psText -match 'Assert-NoRunningSystemInstall') 'install.ps1 refuses a second copy beside a running system install'
    Check ($Bin -match 'Trellis[\\/]bin$' -and $Bin -like '*AppData*Local*') "dot-sourced default bin dir is the per-user one ($Bin)"
    Check ($Bin -notlike "$pf*" -and $State -notlike "$pd*") 'default paths are not under Program Files or ProgramData'

    # 5. -Check on clean and dirty temp ProgramData/ProgramFiles (system mode) and LOCALAPPDATA (user mode).
    $env:TRELLIS_BROWSER_SHA256 = ''; $env:TRELLIS_BROWSER_BIN_SHA256 = ''
    $r = Run-Exe @('-File', $install, '-Check')
    $chkU0 = $r.Out
    Check ($r.Code -eq 0 -and $chkU0 -match 'nothing left') "-Check (user mode) on clean tree exits 0 ($($r.Code))"
    $uBin = [System.IO.Path]::Combine($la, 'Trellis', 'bin', 'trellisd.exe')
    [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $uBin)); [System.IO.File]::WriteAllText($uBin, 'stub')
    $r = Run-Exe @('-File', $install, '-Check')
    $chkU1 = $r.Out
    Check ($r.Code -eq 1 -and $chkU1 -match 'leftover binary:') "-Check (user mode) sees a leftover under LOCALAPPDATA ($($r.Code))"
    Remove-Item -LiteralPath (Join-Path $la 'Trellis') -Recurse -Force
    # -Check also asks this machine for a service, tasks, accounts and profiles, and Windows gives every new process the real
    # ProgramFiles. A wrapper sets the temp folders again and hides the machine's own, so a host with Trellis on it works too.
    $hermetic = Join-Path $tmp 'check-system.ps1'
    [System.IO.File]::WriteAllText($hermetic, ((@(
        'param([string]$TInstall, [string]$TProgramFiles, [string]$TSystemDrive)'
        '$env:ProgramFiles = $TProgramFiles; $env:SystemDrive = $TSystemDrive'
        'function Get-Service { }'
        'function Get-ScheduledTask { }'
        'function Get-LocalUser { }'
        'function Get-CimInstance { }'
        '& $TInstall -Mode system -Check'
        'exit $LASTEXITCODE'
    ) -join "`n") + "`n"))
    function Run-SystemCheck { return Run-Exe @('-File', $hermetic, '-TInstall', $install, '-TProgramFiles', $pf, '-TSystemDrive', (Join-Path $tmp 'sysdrive')) }
    $r = Run-SystemCheck
    $chk0 = $r.Out
    Check ($r.Code -eq 0 -and $chk0 -match 'nothing left') "-Check on clean tree exits 0 ($($r.Code))"
    if ($r.Code -ne 0) { Write-Host $chk0 }

    foreach ($rel in 'Trellis\core\ledger.db', 'Trellis\config\core.toml', 'Trellis\agents\coder\profile', 'Trellis\ws\coder\work.txt') {
        $p = [System.IO.Path]::Combine($pd, ($rel -replace '\\', [System.IO.Path]::DirectorySeparatorChar))
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $p))
        [System.IO.File]::WriteAllText($p, 'stub')
    }
    foreach ($rel in 'Trellis\bin\trellisd.exe', 'Trellis\browser\chrome-headless-shell-win64\chrome-headless-shell.exe') {
        $p = [System.IO.Path]::Combine($pf, ($rel -replace '\\', [System.IO.Path]::DirectorySeparatorChar))
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $p))
        [System.IO.File]::WriteAllText($p, 'stub')
    }
    $r = Run-SystemCheck
    $chk1 = $r.Out
    Check ($r.Code -eq 1) "-Check with leftovers exits 1 ($($r.Code))"
    $chkLines = @($chk1 -split "`r?`n" | Where-Object { $_ -match '^leftover ' })
    Check ($chkLines.Count -ge 5 -and $chk1 -match 'leftover binary:' -and $chk1 -match 'leftover browser:' -and $chk1 -match 'leftover home:' -and $chk1 -match 'leftover state:' -and $chk1.Contains("leftover binary: $(Join-Path $pf 'Trellis')")) "-Check prints one line per leftover ($($chkLines.Count) lines)"
} finally {
    $env:ProgramData = $oldPD; $env:ProgramFiles = $oldPF; $env:LOCALAPPDATA = $oldLA
    $env:TRELLIS_BROWSER_SHA256 = $oldBS; $env:TRELLIS_BROWSER_BIN_SHA256 = $oldBBS
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

if ($script:failed -gt 0) { Write-Host "$($script:failed) failed"; exit 1 }
Write-Host 'test-install.ps1: all passed'
exit 0
