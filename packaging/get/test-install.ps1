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
    Try-Check "Get-BundlePlan bundle $($c[0]) installed '$($c[1])' is $($c[2])" { (Get-BundlePlan $c[0] $c[1]) -ceq $c[2] }
}
# Windows PowerShell 5.1 under -File -WhatIf: Get-FileHash returns nothing; an empty local stand-in simulates that on any host.
$abc = Join-Path $tmp 'abc.txt'; [System.IO.File]::WriteAllText($abc, 'abc')
function Get-ShaWithoutFileHash([string]$Path) { function Get-FileHash { }; return Get-TrellisSha256 $Path }
Try-Check 'file hash does not use Get-FileHash (Windows PowerShell 5.1 returns nothing from it under -File -WhatIf)' { (Get-ShaWithoutFileHash $abc) -ceq 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }

# The dot-sourced $State is a real user path: point it at a temp folder, restore after.
$oldState = $State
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
} finally { $State = $oldState }

# 2d. The agent part, step by step (docs/v1.5.0/ax0-installed-folder-and-installer.md 4.2 and 4.5). Everything that would reach this
# machine (services, tasks, processes, machine variables, icacls) is a fake defined in Invoke-Faked and gone when it returns; the
# installer's folders are temp folders. $fk holds what the fake machine answers and the calls it got.
$onWindows = [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT
$me = [System.Environment]::UserName
$work = Join-Path $tmp 'ap-work'; [void][System.IO.Directory]::CreateDirectory($work)
foreach ($n in 'aux-windows-amd64.tar', 'aux-windows-amd64.sig.json', 'owner-keys.json') { [System.IO.File]::WriteAllText((Join-Path $work $n), "stub $n") }
function Read-Text([string]$Path) { return [System.IO.File]::ReadAllText($Path) }
function In-Data([string[]]$Names) { $p = $DataDir; foreach ($n in $Names) { $p = Join-Path $p $n }; return $p }

function Use-Machine([string]$Name) {
    $script:DataDir = Join-Path $tmp $Name
    $script:Bin = In-Data 'pf-bin'; $script:State = In-Data 'core'; $script:ConfigDir = In-Data 'config'; $script:LogsDir = In-Data 'logs'
    $script:Mode = 'system'; $script:AgentWaitS = 1; $script:plan = @()
    $slot = In-Data 'slot-b'
    foreach ($d in $Bin, $State, $ConfigDir, $slot) { [void][System.IO.Directory]::CreateDirectory($d) }
    [System.IO.File]::WriteAllText((Join-Path $slot 'node.exe'), 'stub node of slot b')
    $script:fk = @{
        Calls = New-Object System.Collections.ArrayList; Slot = $slot; StageRc = 0; SlotRc = 0; ListRc = 0; CreateRc = 0
        Agents = @("overlord-old`ttrellis-a-1`t0`thome`tws", "helper`toverlord`t0`thome`tws")   # neither of them is the agent 'overlord'
        Task = $false; StartFails = $false; OnStart = { }; Writer = $null; Procs = @()
    }
}

function Invoke-Faked([scriptblock]$Do) {
    function Add-Call([string]$Line) { [void]$fk.Calls.Add($Line) }
    function Invoke-Trellisd {
        $line = $args -join ' '; $rc = 0
        Add-Call "trellisd $line"
        if ($line -like 'ctl stage *') { $rc = $fk.StageRc }
        elseif ($line -like 'ctl slot-dir *') { $rc = $fk.SlotRc; if ($rc -eq 0) { $fk.Slot } }
        elseif ($line -like 'ctl agent list *') { $rc = $fk.ListRc; if ($rc -eq 0) { $fk.Agents } }
        elseif ($line -like 'ctl agent create *') { $rc = $fk.CreateRc; if ($rc -eq 0) { $fk.Agents += "$($args[-1])`ttrellis-a-2`t0`thome`tws" } }
        $global:LASTEXITCODE = $rc
    }
    function Get-Service { }
    function Start-Service([string]$Name) { Add-Call "start-service $Name" }
    function Stop-Service([string]$Name) { Add-Call "stop-service $Name" }
    function Get-ScheduledTask([string]$TaskName) { if ($fk.Task -and $TaskName -eq 'TrellisAux') { [pscustomobject]@{ TaskName = $TaskName; State = 'Running' } } }
    function Start-ScheduledTask([string]$TaskName) { Add-Call "start-task $TaskName"; if ($fk.StartFails) { throw 'stub: the task cannot start' }; & $fk.OnStart }
    function Stop-ScheduledTask([string]$TaskName) { Add-Call "stop-task $TaskName" }
    function Register-ScheduledTask { Add-Call 'register-scheduledtask' }
    function Unregister-ScheduledTask([string]$TaskName) { Add-Call "unregister-task $TaskName"; $fk.Task = $false }
    function Get-CimInstance {
        [CmdletBinding()] param([Parameter(Position = 0)][string]$ClassName, [string]$Filter)
        if ($ClassName -eq 'Win32_Process') { $fk.Procs | Where-Object { $Filter -eq '' -or $Filter.Contains("'$($_.Name)'") } }
    }
    function Stop-Process([int[]]$Id) { foreach ($i in $Id) { Add-Call "stop-process $i" }; $fk.Procs = @($fk.Procs | Where-Object { $Id -notcontains $_.ProcessId }) }
    function icacls.exe { Add-Call 'icacls' }
    function Set-MachineVariable([string]$Name, [string]$Value) { Add-Call "variable $Name=$Value" }
    function Grant-DesktopUser([string]$User, [string]$Folder) { Add-Call "grant $User $Folder" }
    function Register-AgentTask([string]$RunFile) { Add-Call "register-task $RunFile"; $fk.Task = $true }
    $script:err = ''; $script:out = ''
    try { $script:out = & $Do 6>&1 | Out-String } catch { $script:err = $_.Exception.Message }
    finally { if ($null -ne $fk.Writer) { $fk.Writer.Dispose() } }
    if ($script:err -ne '' -and $script:err -notmatch '^E\d+: ') { throw $script:err }
}
function Get-Plan([string]$BundlePlan) { Invoke-Faked { $script:plan = @(Get-AgentPartPlan (Get-AgentPartFacts 'overlord' $BundlePlan)) }; return ($script:plan -join ',') }
function Run-AgentPart([string[]]$Plan, [bool]$Had) { Invoke-Faked { Install-AgentPart -Plan $Plan -Work $work -Had $Had -Agent 'overlord' -User 'me' } }
function Test-Keys { $p = Join-Path $ConfigDir 'owner-keys.json'; return (Test-Path -LiteralPath $p) -and (Read-Text $p) -ceq 'stub owner-keys.json' }
function Get-StageCall { return "trellisd ctl stage $(Join-Path $work 'aux-windows-amd64.tar') $(Join-Path $work 'aux-windows-amd64.sig.json') --activate --state-dir $State --owner-keys $(Join-Path $work 'owner-keys.json')" }

# The starter of section 4.2 for the standard folders and the desktop user 'me' (compared with CRLF line ends).
$starter42 = @'
@echo off
rem kheira-starter 2
:loop
set SLOTDIR=
set TRELLIS_UIA_USER=me
set TEMP=C:\ProgramData\Trellis\uiatmp
set TMP=C:\ProgramData\Trellis\uiatmp
"C:\Program Files\Trellis\bin\trellisd.exe" ctl slot-dir --cmd > "C:\ProgramData\Trellis\aux-slot.cmd" 2>nul
if errorlevel 1 "C:\Program Files\Trellis\bin\node.exe" "C:\ProgramData\Trellis\aux-slot.mjs" > "C:\ProgramData\Trellis\aux-slot.cmd"
call "C:\ProgramData\Trellis\aux-slot.cmd"
"C:\Program Files\Trellis\bin\node.exe" "%SLOTDIR%\node_modules\@trellis\aux-node\src\main.js" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config "C:\ProgramData\Trellis\auxconf" --aux-state "C:\ProgramData\Trellis\auxstate" --interval-ms 1000 >> "C:\ProgramData\Trellis\logs\trellis-aux.log" 2>&1
ping -n 4 127.0.0.1 >nul
goto loop
'@
$always = 'owner-keys,node,folders,account,variables,rights,slot-file'   # the steps of every run on a machine that has its settings file

$oldVars = @{}
foreach ($v in 'DataDir', 'Bin', 'State', 'ConfigDir', 'LogsDir', 'Mode', 'AgentWaitS') { $oldVars[$v] = Get-Variable -Name $v -ValueOnly -ErrorAction SilentlyContinue }
try {
    Use-Machine 'm-empty'
    Try-Check 'MAIN: empty machine: the plan has every step in order and running it writes a starter that asks the core for the slot folder' {
        $p = Get-Plan 'stage'; Run-AgentPart $script:plan $false
        $text = Read-Text (In-Data 'aux-run.cmd')
        $p -ceq 'stage,owner-keys,node,folders,account,settings,variables,rights,slot-file,starter,task' -and $script:err -eq '' -and
        $text.Contains('ctl slot-dir --cmd') -and $text.Contains('"%SLOTDIR%\') -and -not $text.Contains('\aux\%SLOT%')
    }
    Try-Check 'empty machine: the calls made, in order' {
        $ledger = "--state-dir $State --ledger $(Join-Path $State 'ledger.db')"
        ($fk.Calls -join "`n") -ceq (@((Get-StageCall), "trellisd ctl slot-dir --state-dir $State", "trellisd ctl agent list $ledger", "trellisd ctl agent create $ledger overlord",
                "variable TRELLIS_AUX_CONFIG=$(In-Data 'auxconf')", "variable TRELLIS_AUX_STATE=$(In-Data 'auxstate')",
                "grant me $(In-Data 'uiatmp')", "register-task $(In-Data 'aux-run.cmd')") -join "`n")
    }
    Try-Check 'empty machine: owner keys, node.exe of the active slot, folders and the starter files are there' {
        (Test-Keys) -and (Read-Text (Join-Path $Bin 'node.exe')) -ceq 'stub node of slot b' -and
        @(@('auxconf', 'agents'), 'auxstate', 'logs', 'uiatmp' | Where-Object { -not (Test-Path -LiteralPath (In-Data $_) -PathType Container) }).Count -eq 0 -and
        [System.IO.File]::ReadAllBytes((In-Data 'aux-run.cmd'))[0] -eq 0x40 -and (Read-Text (In-Data 'aux-run.cmd')) -ceq (Get-StarterText $Bin $DataDir 'me') -and
        (Read-Text (In-Data 'aux-slot.mjs')) -ceq (Get-SlotFileText $DataDir) -and (Read-Text (In-Data 'aux-slot.cmd')) -ceq ''
    }
    $setFile = In-Data 'auxconf', 'agents', 'overlord.toml'
    Try-Check 'empty machine: the settings file is the one of windows-agent-part.ps1 (planner; tester for a missioner)' {
        $tail = "model = `"deepseek/deepseek-v4-flash-0731`"`ntoolsets = [`"files`", `"web`", `"memory`", `"history`", `"escalation`", `"pane`", `"skills`"]"
        (Read-Text $setFile).Replace("`r`n", "`n").TrimEnd() -ceq "persona = `"You are the Kheira overlord, the planner for the owner's machines.`"`nrole = `"planner`"`n$tail" -and
        (Get-AgentSettingsText 'missioner').Replace("`r`n", "`n").TrimEnd() -ceq "persona = `"You are a Kheira minion agent. You do the owner's missions on this machine.`"`nrole = `"tester`"`n$tail"
    }

    Try-Check 'second full run: the settings file the owner changed keeps its hash, the account is not created twice, starter and task are kept' {
        [System.IO.File]::AppendAllText($setFile, "`n# the owner's line`n"); $h = Get-TrellisSha256 $setFile
        [System.IO.File]::WriteAllText((In-Data 'aux-run.cmd'), 'kept starter'); $fk.Calls.Clear()
        $p = Get-Plan 'stage'; Run-AgentPart $script:plan $true
        $p -ceq "stage,$always" -and $script:err -eq '' -and (Get-TrellisSha256 $setFile) -ceq $h -and
        @($fk.Calls -like 'trellisd ctl agent list *').Count -eq 1 -and @($fk.Calls -like 'trellisd ctl agent create *').Count -eq 0 -and
        @($fk.Calls -like 'register-task *').Count -eq 0 -and (Read-Text (In-Data 'aux-run.cmd')) -ceq 'kept starter'
    }
    Try-Check 'a starter without the task is written again' {
        $fk.Task = $false; $p = Get-Plan 'same'; Run-AgentPart $script:plan $true
        $p -ceq "$always,starter,task" -and $script:err -eq '' -and (Read-Text (In-Data 'aux-run.cmd')).Contains('kheira-starter 2')
    }
    foreach ($c in @(@($false, $false, ',starter,task'), @($true, $false, ',starter,task'), @($false, $true, ',starter'), @($true, $true, ''))) {
        Try-Check "plan with the starter $($c[0]) and the task $($c[1]) ends in 'slot-file$($c[2])'" {
            (@(Get-AgentPartPlan @{ Stage = $false; Settings = $true; Starter = $c[0]; Task = $c[1] }) -join ',') -ceq "$always$($c[2])"
        }
    }

    Try-Check 'Get-StarterText is section 4.2 word for word, with CRLF line ends' {
        (Get-StarterText 'C:\Program Files\Trellis\bin' 'C:\ProgramData\Trellis' 'me') -ceq ($starter42.Replace("`r`n", "`n").Replace("`n", "`r`n") + "`r`n")
    }
    $jsState = "'\\\\?\\C:\\ProgramData\\Trellis\\aux\\state.json'"
    Try-Check 'Get-SlotFileText reads the old state.json in its \\?\ form' { (Get-SlotFileText 'C:\ProgramData\Trellis').Contains("readFileSync($jsState") }
    if (Get-Command node -CommandType Application -ErrorAction SilentlyContinue) {
        Try-Check 'aux-slot.mjs run by node prints set SLOT and set SLOTDIR' {
            $sj = Join-Path $tmp 'slot-state.json'; [System.IO.File]::WriteAllText($sj, '{"current":"b"}')
            $mjs = Join-Path $tmp 'slot.mjs'; [System.IO.File]::WriteAllText($mjs, (Get-SlotFileText 'C:\ProgramData\Trellis').Replace($jsState, "'$($sj.Replace('\', '\\'))'"))
            (@(& node $mjs) -join '|') -ceq 'set SLOT=b|set SLOTDIR=C:\ProgramData\Trellis\aux\b'
        }
    } else { Write-Host 'skip aux-slot.mjs run by node (no node here)' }

    if ($onWindows) {
        # The two cmd lines of the starter for real: `> file 2>nul` then `if errorlevel 1`. Only the stubs can run: X:\bin is replaced.
        Use-Machine 'm-cmd'
        foreach ($d in 'logs', 'uiatmp') { [void][System.IO.Directory]::CreateDirectory((In-Data $d)) }
        [System.IO.File]::WriteAllText((In-Data 'from-core.txt'), "set SLOT=b`nset SLOTDIR=$(In-Data 'dir-from-core')`n")
        [System.IO.File]::WriteAllText((In-Data 'from-mjs.txt'), "set SLOT=a`nset SLOTDIR=$(In-Data 'dir-from-mjs')`n")
        [System.IO.File]::WriteAllText((In-Data 'node-stub.cmd'), "@echo off`r`nif /i `"%~nx1`"==`"aux-slot.mjs`" (type `"$(In-Data 'from-mjs.txt')`") else (>>`"$(In-Data 'ran.txt')`" echo %* user=%TRELLIS_UIA_USER% temp=%TEMP%)`r`n")
        function Run-Starter([string]$CoreLines) {
            $core = In-Data 'core-stub.cmd'; $run = In-Data 'aux-run.cmd'
            [System.IO.File]::WriteAllText($core, "@echo off`r`n$CoreLines`r`n")
            $s = (Get-StarterText 'X:\bin' $DataDir 'me').Replace('"X:\bin\trellisd.exe"', "call `"$core`"").Replace('"X:\bin\node.exe"', "call `"$(In-Data 'node-stub.cmd')`"")
            $s = $s.Replace("goto loop`r`n", "exit /b 0`r`n").Replace("ping -n 4 127.0.0.1 >nul`r`n", '')
            if ($s -match 'X:\\bin|goto loop|ping ') { throw 'the starter has another text than expected; not run' }
            [System.IO.File]::WriteAllText($run, $s); [System.IO.File]::Delete((In-Data 'ran.txt'))
            & $env:ComSpec /d /c $run | Out-Null
            return (Read-Text (In-Data 'ran.txt')).Trim()
        }
        $rest = "\node_modules\@trellis\aux-node\src\main.js`" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config `"$(In-Data 'auxconf')`" --aux-state `"$(In-Data 'auxstate')`" --interval-ms 1000 user=me temp=$(In-Data 'uiatmp')"
        Try-Check 'starter under cmd.exe: the folder the core prints is the one that runs' {
            (Run-Starter "type `"$(In-Data 'from-core.txt')`"`r`nexit /b 0") -ceq "`"$(In-Data 'dir-from-core')$rest"
        }
        Try-Check 'starter under cmd.exe: a core that exits 2 (1.4.7) makes it use aux-slot.mjs' {
            (Run-Starter "echo usage: trellisd ctl 1>&2`r`nexit /b 2") -ceq "`"$(In-Data 'dir-from-mjs')$rest"
        }
    }

    # Install-AgentPart: single steps and failures. A machine that had an agent part gets its service, then its task, started again.
    Try-Check 'Install-AgentPart stage: one ctl stage of the work files, then owner-keys.json installed' {
        Use-Machine 'm-stage'; Run-AgentPart @('stage', 'owner-keys') $true
        $script:err -eq '' -and ($fk.Calls -join "`n") -ceq (Get-StageCall) -and (Test-Keys)
    }
    Try-Check 'Install-AgentPart without stage: no ctl stage, owner-keys.json still installed' {
        Use-Machine 'm-same'; Run-AgentPart @('owner-keys') $true
        $script:err -eq '' -and $fk.Calls.Count -eq 0 -and (Test-Keys)
    }
    $refused = '^E6: .*the agent part was not installed: '
    foreach ($had in $true, $false) {
        $again = if ($had) { "start-service $ServiceName,start-task TrellisAux" } else { '' }
        foreach ($c in @(@('stage', 'StageRc'), @('node', 'SlotRc'), @('account', 'ListRc'), @('account', 'CreateRc'))) {
            Try-Check "Install-AgentPart $($c[0]) with $($c[1]) 1 (had service $had): E6 agent part, started again only when it had one" {
                Use-Machine "m-$($c[1])-$had"; $fk.Task = $true; $fk[$c[1]] = 1; Run-AgentPart @($c[0], 'owner-keys') $had
                $script:err -match $refused -and ((@($fk.Calls -like 'start-*') -join ',') -ceq $again) -and -not (Test-Keys) -and
                ($c[1] -ne 'ListRc' -or @($fk.Calls -like 'trellisd ctl agent create *').Count -eq 0)
            }
        }
        Try-Check "Install-AgentPart failed owner-keys copy (had service $had, no task): E6 agent part, service started again only when it had one" {
            Use-Machine "m-keys-$had"; $script:ConfigDir = In-Data 'nodir', 'missing'; Run-AgentPart @('owner-keys') $had
            $script:err -match $refused -and (($fk.Calls -join ',') -ceq $(if ($had) { "start-service $ServiceName" } else { '' }))
        }
    }

    # Start-AgentPart: only a ready line written after the start counts. The writer stays open, as the starter's `>>` does.
    function Run-Start([string]$Name, [string]$Before, [string]$After) {
        Use-Machine $Name; [void][System.IO.Directory]::CreateDirectory($LogsDir)
        $log = Join-Path $LogsDir 'trellis-aux.log'
        if ($Before -ne '') { [System.IO.File]::WriteAllText($log, $Before) }
        $fk.OnStart = {
            $fk.Writer = New-Object System.IO.FileStream($log, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
            $b = [System.Text.Encoding]::ASCII.GetBytes($After); $fk.Writer.Write($b, 0, $b.Length); $fk.Writer.Flush()
        }.GetNewClosure()
        Invoke-Faked { Start-AgentPart 'overlord' }
    }
    foreach ($before in "old line`naux-node ready`n", '') {
        Try-Check "Start-AgentPart: a ready line after the start is running (log before: $($before.Length) bytes)" {
            Run-Start "m-ready-$($before.Length)" $before "starting`naux-node ready`n"
            $script:err -eq '' -and $script:out -match 'the agent part is running \(overlord\)' -and ($fk.Calls -join ',') -ceq 'start-task TrellisAux'
        }
    }
    Try-Check 'Start-AgentPart: only an old ready line is E7 with the agent part and the last log lines' {
        Run-Start 'm-oldready' "aux-node ready`n" "boom: no model`nlast words`n"
        $script:err -match '^E7: .*agent part' -and $script:err.Contains('boom: no model') -and $script:err.Contains('last words')
    }
    Try-Check 'Start-AgentPart: a task that cannot start is E7 with the agent part' {
        Use-Machine 'm-nostart'; $fk.StartFails = $true; Invoke-Faked { Start-AgentPart 'overlord' }
        $script:err -match '^E7: .*agent part'
    }

    # Resolve-DesktopUser. A second way to write the same account tells the kept name from the default one.
    $kept = if ($onWindows) { "$([System.Environment]::UserDomainName)\$me" } else { 'someone' }
    Try-Check 'desktop user: the given name, else the kept one, else the user running the installer' {
        (Resolve-DesktopUser $me $kept) -ceq $me -and (Resolve-DesktopUser '' $kept) -ceq $kept -and ((Resolve-DesktopUser '' '') -split '\\')[-1] -eq $me
    }
    foreach ($c in '"', '%', '&', '|', '<', '>', '^', '!', "`n", "`r") {
        Try-Check "desktop user: a name with character $([int][char]$c) is refused with 2" { (Code-Of { Resolve-DesktopUser "a${c}b" '' }) -eq 2 }
    }
    Try-Check 'desktop user: a kept name is checked too' { (Code-Of { Resolve-DesktopUser '' 'a&b' }) -eq 2 }
    if ($onWindows) { Try-Check 'desktop user: a name that is no account is refused with 2' { (Code-Of { Resolve-DesktopUser 'no-such-user-4711' '' }) -eq 2 } }

    # Stop-AgentTask ends the starter's cmd.exe and the agent part's node.exe, nothing else on the machine.
    function Use-Processes([string]$Name) {
        Use-Machine $Name; $fk.Task = $true; $run = In-Data 'aux-run.cmd'; $node = Join-Path $Bin 'node.exe'
        $fk.Procs = @(@(
                @(11, 'node.exe', $node, "`"$node`" main.js"), @(12, 'cmd.exe', 'cmd.exe', "cmd.exe /c `"$run`""), @(13, 'cmd.exe', 'cmd.exe', 'cmd.exe /c other.cmd'),
                @(14, 'node.exe', (In-Data 'other', 'node.exe'), "node.exe x.js `"$run`" `"$node`""), @(15, 'notepad.exe', 'notepad.exe', "notepad.exe `"$run`""),
                @(16, 'cmd.exe', $null, $null), @(17, 'node.exe', $null, $null)
            ) | ForEach-Object { [pscustomobject]@{ ProcessId = [uint32]$_[0]; Name = $_[1]; ExecutablePath = $_[2]; CommandLine = $_[3] } })
    }
    Try-Check 'Stop-AgentTask stops the task, then its cmd.exe, then its node.exe; other processes are left alone' {
        Use-Processes 'm-stop'; Invoke-Faked { Stop-AgentTask }
        $script:err -eq '' -and ($fk.Calls -join ',') -ceq 'stop-task TrellisAux,stop-process 12,stop-process 11'
    }
    Try-Check 'Remove-AgentTask also unregisters the task' {
        Use-Processes 'm-remove'; Invoke-Faked { Remove-AgentTask }
        $script:err -eq '' -and ($fk.Calls -join ',') -ceq 'stop-task TrellisAux,stop-process 12,stop-process 11,unregister-task TrellisAux'
    }
    Try-Check 'Remove-AgentTask on a machine without the task unregisters nothing' {
        Use-Machine 'm-notask'; Invoke-Faked { Remove-AgentTask }
        $script:err -eq '' -and @($fk.Calls -like 'unregister-task*').Count -eq 0
    }
    Try-Check 'Remove-AgentVariables clears only a value this installer sets' {
        Use-Machine 'm-vars'
        Invoke-Faked { function Get-MachineVariable([string]$Name) { if ($Name -eq 'TRELLIS_AUX_CONFIG') { In-Data 'auxconf' } else { 'E:\own\state' } }; Remove-AgentVariables }
        $script:err -eq '' -and ($fk.Calls -join ',') -ceq 'variable TRELLIS_AUX_CONFIG='
    }
} finally { foreach ($v in $oldVars.Keys) { Set-Variable -Name $v -Value $oldVars[$v] } }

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
    # A system run also asks this machine for a service, tasks, accounts and profiles, and Windows gives every new process the real
    # ProgramFiles. This wrapper sets the temp folders again and hides the machine's own, so a host with Trellis on it works too.
    $hermetic = Join-Path $tmp 'hermetic.ps1'
    [System.IO.File]::WriteAllText($hermetic, ((@(
        'param([Parameter(Position = 0)][string]$JoinArg, [string]$From, [string]$Mode, [string]$DesktopUser, [switch]$CoreOnly, [switch]$Check, [switch]$WhatIf,'
        '    [string]$TInstall, [string]$TProgramFiles, [string]$TSystemDrive, [string]$TTask)'
        '$env:ProgramFiles = $TProgramFiles; $env:SystemDrive = $TSystemDrive'
        'function Get-Service { }'
        'function Get-ScheduledTask([string]$TaskName) { if ($TTask -ne "" -and $TaskName -eq $TTask) { [pscustomobject]@{ TaskName = $TaskName; State = "Running" } } }'
        'function Get-LocalUser { }'
        'function Get-CimInstance { }'
        '$pass = @{}; foreach ($k in $PSBoundParameters.Keys) { if ($k -cnotmatch "^T[A-Z]") { $pass[$k] = $PSBoundParameters[$k] } }'
        '& $TInstall @pass'
        'exit $LASTEXITCODE'
    ) -join "`n") + "`n"))
    function Run-Hermetic([string[]]$More) { return Run-Exe (@('-File', $hermetic, '-TInstall', $install, '-TProgramFiles', $pf, '-TSystemDrive', (Join-Path $tmp 'sysdrive')) + $More) }
    function Run-SystemCheck([string]$Task) { return Run-Hermetic (@('-Mode', 'system', '-Check') + $(if ($Task) { @('-TTask', $Task) } else { @() })) }
    function Run-Full([string[]]$More) { return Run-Hermetic (@('-From', $full.Dir, $full.Arg, '-WhatIf') + $More) }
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
    $r = Run-Full @('-Mode', 'system')
    Check ($r.Code -eq 0 -and $r.Out -match 'agent part: version 1\.5\.0 will be installed') "complete bundle plans agent part 1.5.0 ($($r.Code))"
    $says = 'desktop control runs for '
    Check ($r.Out -match "$says\S") 'a system install says who desktop control runs for'
    $r = Run-Full @('-Mode', 'system', '-DesktopUser', $me)
    $at = $r.Out.IndexOf("$says$me")
    Check ($r.Code -eq 0 -and $at -ge 0 -and $r.Out.IndexOf('What if') -gt $at) "-DesktopUser: the name is printed before anything changes ($($r.Code))"
    $r = Run-Full @('-Mode', 'system', '-DesktopUser', 'a&b')
    Check ($r.Code -eq 2) "-DesktopUser 'a&b' exits 2 ($($r.Code))"
    $r = Run-Full @('-Mode', 'system', '-CoreOnly'); $r2 = Run-Full @('-Mode', 'user')
    Check ($r.Code -eq 0 -and $r2.Code -eq 0 -and "$($r.Out)$($r2.Out)" -notmatch $says) "-CoreOnly and -Mode user name no desktop user ($($r.Code) $($r2.Code))"

    # Installed version faked through a wrapper that dot-sources install.ps1 and replaces Get-InstalledAgentVersion.
    $wrap = Join-Path $tmp 'wrap.ps1'
    [System.IO.File]::WriteAllText($wrap, ((@(
        '[CmdletBinding(SupportsShouldProcess = $true)]'
        'param([string]$TInstall, [string]$TBundle, [string]$TArg, [string]$TVersion)'
        '. $TInstall -Mode system -From $TBundle $TArg'
        'function Get-InstalledAgentVersion([string]$Trellisd) { return $TVersion }'
        'function Get-Service { }; function Get-ScheduledTask { }; function Get-CimInstance { }'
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

    $mainRx = @([regex]::Matches($psText, "-match '([^']*E\(\\d\+\)[^']*)'"))[-1].Groups[1].Value
    Check ("E7: not ready; last log lines:`nlast words" -match $mainRx -and $Matches[1] -eq '7' -and $Matches[2] -match 'last words') 'a failure that carries log lines keeps its exit code (main block)'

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
    $r = Run-SystemCheck
    $chk0 = $r.Out
    Check ($r.Code -eq 0 -and $chk0 -match 'nothing left') "-Check on clean tree exits 0 ($($r.Code))"
    if ($r.Code -ne 0) { Write-Host $chk0 }

    # 5b. What the agent part leaves: the starter files and the task.
    $td = Join-Path $pd 'Trellis'
    function New-Left([string[]]$Names) {
        $p = $td; foreach ($n in $Names) { $p = Join-Path $p $n }
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $p)); [System.IO.File]::WriteAllText($p, 'stub'); return $p
    }
    function Get-Leftovers([string]$Out) { return (@($Out -split "`r?`n" | Where-Object { $_ -match '^leftover ' } | Sort-Object) -join '|') }
    $starters = @(New-Left 'aux-run.cmd')
    $r = Run-SystemCheck
    Check ($r.Code -eq 1 -and (Get-Leftovers $r.Out) -ceq "leftover starter: $($starters[0])") "-Check with one left aux-run.cmd reports it and exits 1 ($($r.Code))"
    $starters += @((New-Left 'aux-slot.cmd'), (New-Left 'aux-slot.mjs'))
    $r = Run-SystemCheck
    Check ($r.Code -eq 1 -and (Get-Leftovers $r.Out) -ceq (@($starters | ForEach-Object { "leftover starter: $_" }) -join '|')) "-Check reports each left starter file ($($r.Code))"

    # Uninstall that keeps the state, with everything outside the temp folders faked.
    $unwrap = Join-Path $tmp 'uninstall.ps1'
    [System.IO.File]::WriteAllText($unwrap, ((@(
        '[CmdletBinding(SupportsShouldProcess = $true)]'
        'param([string]$TInstall, [string]$TRoot, [string]$TProgramFiles, [string]$TSystemDrive)'
        '$env:ProgramFiles = $TProgramFiles; $env:SystemDrive = $TSystemDrive'
        '. $TInstall -Mode system -Uninstall'
        'foreach ($d in $DataDir, $TrellisPF, $Bin, $State) { if (-not $d.StartsWith($TRoot)) { exit 99 } }'
        'function Test-Admin { return $true }'
        'function Get-Process { }; function Stop-Process { }; function Get-Service { }; function Stop-Service { }; function Get-LocalUser { }; function Get-CimInstance { }'
        'function icacls.exe { }; function takeown.exe { }; function sc.exe { }; function Stop-ScheduledTask { }'
        '$script:hasTask = $true'
        'function Get-ScheduledTask([string]$TaskName) { if ($script:hasTask -and $TaskName -eq "TrellisAux") { [pscustomobject]@{ TaskName = $TaskName; State = "Running" } } }'
        'function Unregister-ScheduledTask([string]$TaskName) { Write-Host "unregistered $TaskName"; $script:hasTask = $false }'
        'try { $code = @(Uninstall-Trellis)[-1]; exit ([int]$code) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 70 }'
    ) -join "`n") + "`n"))
    $uia = Split-Path -Parent (New-Left 'uiatmp', 'x.tmp')
    $keep = @((New-Left 'core', 'ledger.db'), (New-Left 'auxconf', 'agents', 'overlord.toml'))
    $r = Run-Exe @('-File', $unwrap, '-TInstall', $install, '-TRoot', $tmp, '-TProgramFiles', $pf, '-TSystemDrive', (Join-Path $tmp 'sysdrive'))
    Check ($r.Code -eq 0 -and $r.Out -match 'unregistered TrellisAux') "-Uninstall that keeps the state removes the task and leaves nothing to report ($($r.Code))"
    Check (@($starters + $uia | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0) '-Uninstall that keeps the state removes the starter files and uiatmp'
    Check (@($keep | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 2) '-Uninstall that keeps the state keeps the ledger and the agent settings'
    Remove-Item -LiteralPath $td -Recurse -Force
    $r = Run-SystemCheck 'TrellisAux'
    Check ($r.Code -eq 1 -and (Get-Leftovers $r.Out) -ceq 'leftover service: scheduled task TrellisAux') "-Check with a left task reports it and exits 1 ($($r.Code))"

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
