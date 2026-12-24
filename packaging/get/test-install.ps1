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

function Error-Of([scriptblock]$Block) { try { [void](& $Block); return '' } catch { return $_.Exception.Message } }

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
function Add-Browser([string]$Dir) {   # puts a stub browser zip into a bundle; the answer: the two hashes the installer must be told
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stage = Join-Path $tmp ('browser-stage-' + (Split-Path -Leaf $Dir)); $b = Join-Path $stage 'chrome-headless-shell-win64'
    [void][System.IO.Directory]::CreateDirectory($b)
    $b = Join-Path $b 'chrome-headless-shell.exe'; $zip = Join-Path $Dir 'chrome-headless-shell-win64.zip'
    [System.IO.File]::WriteAllText($b, 'stub chrome-headless-shell')
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip)
    [System.IO.File]::AppendAllText((Join-Path $Dir 'SHA256SUMS'), "$(Get-TrellisSha256 $zip)  chrome-headless-shell-win64.zip`n")
    return @{ Zip = Get-TrellisSha256 $zip; Bin = Get-TrellisSha256 $b }
}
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
# An upgrade changes two keys of [pane] and nothing else of core.toml (compared as the whole text, with CRLF).
$newExe = 'C:\new\shell.exe'; $newSha = 'CD' * 32; $exeLine = 'chromium_path = "C:\\new\\shell.exe"'; $shaLine = "chromium_sha256 = `"$('cd' * 32)`""
$toml = @('[budget]', 'max = 3', '', '[pane]', '# my line', 'enabled = false', 'chromium_path = "C:\\old.exe"', 'replay_days = 9', 'chromium_sha256 = "00"', '', '[fleet]', 'hostname = "h"', '') -join "`r`n"
Try-Check 'Set-PaneConfig -KeepOther changes the browser path and hash only' {
    (Set-PaneConfig $toml $newExe $newSha -KeepOther) -ceq $toml.Replace('chromium_path = "C:\\old.exe"', $exeLine).Replace('chromium_sha256 = "00"', $shaLine)
}
Try-Check 'Set-PaneConfig -KeepOther adds the two keys to a [pane] that has none' {
    $bare = "[pane]`r`nreplay_days = 9`r`n`r`n[fleet]`r`nhostname = `"h`"`r`n"
    (Set-PaneConfig $bare $newExe $newSha -KeepOther) -ceq $bare.Replace("[pane]`r`n", "[pane]`r`n$exeLine`r`n$shaLine`r`n")
}
Try-Check 'Set-PaneConfig -KeepOther without a [pane] table writes the whole table' {
    $none = "[fleet]`nenabled = true`n"; $w = Set-PaneConfig $none $newExe $newSha -KeepOther
    $w -ceq (Set-PaneConfig $none $newExe $newSha) -and $w.Contains("[pane]`nenabled = true`n$exeLine`n$shaLine`n")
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
$kept = if ($onWindows) { "$([System.Environment]::UserDomainName)\$me" } else { 'someone' }   # a second way to write the same account
$work = Join-Path $tmp 'ap-work'; [void][System.IO.Directory]::CreateDirectory($work)
foreach ($n in 'aux-windows-amd64.tar', 'aux-windows-amd64.sig.json', 'owner-keys.json') { [System.IO.File]::WriteAllText((Join-Path $work $n), "stub $n") }
function Read-Text([string]$Path) { return [System.IO.File]::ReadAllText($Path) }
function In-Data([string[]]$Names) { $p = $DataDir; foreach ($n in $Names) { $p = Join-Path $p $n }; return $p }

# The firewall, the trusted roots and the name of the fake machine, in a file of their own: the two wrappers of section 3 and 5b use
# them too. They work on $fk.Rules, $fk.Certs and $fk.HostName. Aliases, because PowerShell finds an alias before a function, so also
# before the function of an installer that is run as a script.
$netFakes = Join-Path $tmp 'net-fakes.ps1'
[System.IO.File]::WriteAllText($netFakes, @'
function Get-NetFirewallRule {
    [CmdletBinding()] param([string[]]$DisplayName)
    [void]$fk.Calls.Add("get-rule $($DisplayName -join ',')")
    $found = @($fk.Rules | Where-Object { $DisplayName -contains $_.DisplayName })
    if ($found.Count -eq 0) { Write-Error "stub: no firewall rule $DisplayName" }   # as the real one
    $found
}
function Remove-NetFirewallRule {
    [CmdletBinding(SupportsShouldProcess = $true)] param([Parameter(Mandatory = $true, ValueFromPipeline = $true)][object[]]$InputObject)
    process { foreach ($r in $InputObject) { [void]$fk.Calls.Add("remove-rule $($r.DisplayName)"); $fk.Rules = @($fk.Rules | Where-Object { $_.Name -ne $r.Name }) } }
}
function New-NetFirewallRule {
    [CmdletBinding(SupportsShouldProcess = $true)]
    param([string]$DisplayName, [string]$Description, [string]$Direction, [string]$Action, [string]$Protocol, [string[]]$LocalPort, [string[]]$Profile, [string[]]$RemoteAddress)
    [void]$fk.Calls.Add("add-rule $DisplayName")
    $rule = [pscustomobject]@{
        Name = [guid]::NewGuid().ToString(); DisplayName = $DisplayName; Description = $Description; Direction = $Direction; Action = $Action
        Protocol = $Protocol; LocalPort = $LocalPort; Profile = $Profile; RemoteAddress = $RemoteAddress
    }
    $fk.Rules = @($fk.Rules) + $rule
    $rule
}
function Open-FakeStore([string]$Access) {
    [void]$fk.Calls.Add("store-open $Access"); $fk.StoresOpen++
    $store = New-Object psobject -Property @{ Access = $Access }
    $store | Add-Member ScriptProperty Certificates {   # a new list each time, as the real one
        $all = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        foreach ($c in $fk.Certs) { [void]$all.Add($c) }
        return , $all
    }
    $store | Add-Member ScriptMethod Add {
        param($Cert) if ($this.Access -ne 'ReadWrite') { throw 'stub: access denied' }
        [void]$fk.Calls.Add("store-add $($Cert.Subject)"); $fk.Certs = @($fk.Certs | Where-Object { $_.Thumbprint -ne $Cert.Thumbprint }) + $Cert
    }
    $store | Add-Member ScriptMethod Remove {
        param($Cert) if ($this.Access -ne 'ReadWrite') { throw 'stub: access denied' }
        [void]$fk.Calls.Add("store-remove $($Cert.Subject)"); $fk.Certs = @($fk.Certs | Where-Object { $_.Thumbprint -ne $Cert.Thumbprint })
    }
    $store | Add-Member ScriptMethod Close { $fk.StoresOpen-- }
    return $store
}
function Get-FakeHostName { return $fk.HostName }
Set-Alias Open-RootStore Open-FakeStore
Set-Alias Get-ThisHostName Get-FakeHostName
'@)
# Real certificates made in memory; no store of this machine is opened for them. The same name gives the same certificate.
$testCerts = @{}
function New-TestCert([string]$Subject) {
    $ask = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest($Subject, [System.Security.Cryptography.ECDsa]::Create(), [System.Security.Cryptography.HashAlgorithmName]::SHA256)
    $made = $ask.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-1), [DateTimeOffset]::UtcNow.AddDays(30))
    return New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList (, [byte[]]$made.RawData)   # without the key
}
function Get-TestCert([string]$Subject) { if (-not $testCerts[$Subject]) { $testCerts[$Subject] = New-TestCert $Subject }; return $testCerts[$Subject] }
function To-Pem($Cert) {   # what the core writes: PEM with LF line ends
    return "-----BEGIN CERTIFICATE-----`n$(([Convert]::ToBase64String($Cert.RawData) -replace '.{64}', "`$0`n").TrimEnd())`n-----END CERTIFICATE-----`n"
}

function Use-Machine([string]$Name) {
    $script:DataDir = Join-Path $tmp $Name
    $script:Bin = In-Data 'pf-bin'; $script:State = In-Data 'core'; $script:ConfigDir = In-Data 'config'; $script:LogsDir = In-Data 'logs'
    $script:Fleetd = In-Data 'core', 'fleetd'; $script:PinFile = In-Data 'core', 'fleetd', 'pin.json'; $script:ConfigFile = In-Data 'config', 'core.toml'
    $script:PolicyDir = In-Data 'policy'; $script:BrowserDir = In-Data 'pf-browser'
    $script:From = ''; $script:JoinArg = ''; $script:DesktopUser = ''; $script:Overlord = $false; $script:CoreOnly = $false
    $script:Network = ''; $script:Address = ''; $script:AuthKeyFile = ''
    $script:Mode = 'system'; $script:AgentWaitS = 1; $script:WaitS = 1; $script:RetryS = 0; $script:plan = @()
    $slot = In-Data 'slot-b'
    foreach ($d in $Bin, $State, $ConfigDir, $slot) { [void][System.IO.Directory]::CreateDirectory($d) }
    [System.IO.File]::WriteAllText((Join-Path $slot 'node.exe'), 'stub node of slot b')
    $script:fk = @{
        Calls = New-Object System.Collections.ArrayList; Slot = $slot; StageRc = 0; SlotRc = 0; ListRc = 0; CreateRc = 0
        Agents = @("overlord-old`ttrellis-a-1`t0`thome`tws", "helper`toverlord`t0`thome`tws")   # neither of them is the agent 'overlord'
        Tasks = @{}; Service = ''   # the state of each task and of the service TrellisBoot; no entry or '' = not there
        StartFails = $false; OnStart = { }; Writer = $null; Procs = @()
        Installed = ''; RegisterFails = $false; AtProtect = $null
        Link = '{"state":"connected","node_id":"n1"}'; Setup = 'stub: what trellisd setup prints'   # what the core answers
        # The network side. Nobody can be asked; a question that has no answer in Answers is an error, so no test can wait for one.
        Admin = $true; CanAsk = $false; Answers = @(); Asked = New-Object System.Collections.ArrayList; FactsRead = 0
        Facts = @{ Addresses = @(@{ Address = '192.168.1.20'; Prefix = 24; Adapter = 'Ethernet'; Network = 'HomeNet'; Category = 'Private' }); TakenPorts = @() }
        Rules = @(); Certs = @(); StoresOpen = 0; HostName = 'NGOM-PC'; CaText = ''   # the ca.crt the core writes when it starts ('' = none)
    }
}

function Invoke-Faked([scriptblock]$Do) {
    . $netFakes
    function Add-Call([string]$Line) { [void]$fk.Calls.Add($Line) }
    function Invoke-Trellisd {
        $line = $args -join ' '; $rc = 0
        Add-Call "trellisd $line"
        if ($line -like 'ctl stage *') { $rc = $fk.StageRc }
        elseif ($line -like 'ctl slot-dir *') { $rc = $fk.SlotRc; if ($rc -eq 0) { $fk.Slot } }
        elseif ($line -like 'ctl agent list *') { $rc = $fk.ListRc; if ($rc -eq 0) { $fk.Agents } }
        elseif ($line -like 'ctl agent create *') { $rc = $fk.CreateRc; if ($rc -eq 0) { $fk.Agents += "$($args[-1])`ttrellis-a-2`t0`thome`tws" } }
        elseif ($line -like 'realm status *') { $fk.Link }
        elseif ($line -like 'setup *') { Write-Host $fk.Setup }
        $global:LASTEXITCODE = $rc
    }
    function Assert-CanInstall { }
    function Test-Admin { return $fk.Admin }
    function Test-CanAsk { return $fk.CanAsk }
    function Get-LocalNetworkFacts { $fk.FactsRead++; return $fk.Facts }
    function Read-Host([string]$Prompt) {
        [void]$fk.Asked.Add($Prompt); Write-Host "<asked> $Prompt"
        if ($fk.Answers.Count -eq 0) { throw 'stub: a question that nobody expected' }
        $typed = $fk.Answers[0]; $fk.Answers = @($fk.Answers | Select-Object -Skip 1); return $typed
    }
    function Get-InstalledAgentVersion { return $fk.Installed }
    function Register-BootService { Add-Call 'register-service'; if ($fk.RegisterFails) { throw 'E6: stub: cannot register the service' }; $fk.Service = 'Stopped' }
    function Get-Process { }
    function sc.exe { Add-Call 'sc'; $global:LASTEXITCODE = 0 }
    function takeown.exe { Add-Call 'takeown'; $global:LASTEXITCODE = 0 }
    function Get-Service([string]$Name) { if ($Name -eq 'TrellisBoot' -and $fk.Service -ne '') { [pscustomobject]@{ Name = $Name; Status = $fk.Service } } }
    function Start-Service([string]$Name) {
        Add-Call "start-service $Name"; $fk.Service = 'Running'
        if ($fk.CaText -ne '') { [void][System.IO.Directory]::CreateDirectory((In-Data 'core', 'lan')); [System.IO.File]::WriteAllText((In-Data 'core', 'lan', 'ca.crt'), $fk.CaText) }
    }
    function Stop-Service([string]$Name) { Add-Call "stop-service $Name"; $fk.Service = 'Stopped' }
    function Get-ScheduledTask([string]$TaskName) { if ($fk.Tasks[$TaskName]) { [pscustomobject]@{ TaskName = $TaskName; State = $fk.Tasks[$TaskName] } } }
    function Start-ScheduledTask([string]$TaskName) {
        Add-Call "start-task $TaskName"; if ($fk.StartFails) { throw 'stub: the task cannot start' }
        $fk.Tasks[$TaskName] = 'Running'; & $fk.OnStart
    }
    function Stop-ScheduledTask([string]$TaskName) { Add-Call "stop-task $TaskName"; $fk.Tasks[$TaskName] = 'Ready' }
    function Register-ScheduledTask { Add-Call 'register-scheduledtask' }
    function Unregister-ScheduledTask([string]$TaskName) { Add-Call "unregister-task $TaskName"; $fk.Tasks.Remove($TaskName) }
    function Get-CimInstance {
        [CmdletBinding()] param([Parameter(Position = 0)][string]$ClassName, [string]$Filter)
        if ($ClassName -eq 'Win32_Process') { $fk.Procs | Where-Object { $Filter -eq '' -or $Filter.Contains("'$($_.Name)'") } }
    }
    function Stop-Process([int[]]$Id) { foreach ($i in $Id) { Add-Call "stop-process $i" }; $fk.Procs = @($fk.Procs | Where-Object { $Id -notcontains $_.ProcessId }) }
    function icacls.exe { Add-Call 'icacls'; $global:LASTEXITCODE = 0 }
    function Set-MachineVariable([string]$Name, [string]$Value) { Add-Call "variable $Name=$Value" }
    function Grant-DesktopUser([string]$User, [string]$Folder) { Add-Call "grant $User $Folder" }
    function Register-AgentTask([string]$RunFile) { Add-Call "register-task $RunFile"; $fk.Tasks['TrellisAux'] = 'Ready' }
    function Protect-DataFolder([string]$DesktopUser) {   # the real one would lock the temp folder against this test
        $fk.AtProtect = @{ Before = @($fk.Calls); There = @($ConfigFile, (In-Data 'aux-run.cmd'), $PolicyDir, (Join-Path $Bin 'trellisd.exe') | Where-Object { Test-Path -LiteralPath $_ }) }
        Add-Call "protect $DesktopUser"
    }
    $script:err = ''; $said = New-Object System.Collections.ArrayList   # what was printed before an error counts too
    try { & $Do 6>&1 | ForEach-Object { [void]$said.Add("$_") } } catch { $script:err = $_.Exception.Message }
    finally { $script:out = $said -join "`n"; if ($null -ne $fk.Writer) { $fk.Writer.Dispose() } }
    if ($script:err -ne '' -and $script:err -notmatch '^E\d+: ') { throw $script:err }
}
function Get-Plan([string]$BundlePlan) { Invoke-Faked { $script:plan = @(Get-AgentPartPlan (Get-AgentPartFacts 'overlord' $BundlePlan)) }; return ($script:plan -join ',') }
function Run-AgentPart([string[]]$Plan, [string]$Kept) {
    $more = @{}; if ($Kept -ne '') { $more.Starter = $Kept }
    Invoke-Faked { Install-AgentPart -Plan $Plan -Work $work -Agent 'overlord' -User 'me' @more }
}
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
# The steps of a run on a machine that has its settings file; 'convert-starter' and 'stage' go in where they are needed.
$move = 'kept-core,folder'; $always = 'owner-keys,node,folders,account,variables,rights'

# The two starters that are out there (ax0 E7), for the same folders and user: what docs/install/windows-agent-part.ps1 wrote in v1.4.7,
# and the hand-made one (docs/v1.4.0/cu1/aux-launcher.raw.txt). Neither has a line end after 'goto loop'.
function To-Crlf([string]$Text) { return $Text.Replace("`r`n", "`n").Replace("`n", "`r`n") }
$shapes = [ordered]@{ 'v1.4.7' = To-Crlf @'
@echo off
:loop
set TRELLIS_UIA_USER=me
set TEMP=C:\ProgramData\Trellis\uiatmp
set TMP=C:\ProgramData\Trellis\uiatmp
"C:\Program Files\Trellis\bin\node.exe" "C:\ProgramData\Trellis\aux-slot.mjs" > "C:\ProgramData\Trellis\aux-slot.cmd"
call "C:\ProgramData\Trellis\aux-slot.cmd"
"C:\Program Files\Trellis\bin\node.exe" "C:\ProgramData\Trellis\aux\%SLOT%\node_modules\@trellis\aux-node\src\main.js" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config "C:\ProgramData\Trellis\auxconf" --aux-state "C:\ProgramData\Trellis\auxstate" --interval-ms 1000 >> "C:\ProgramData\Trellis\logs\trellis-aux.log" 2>&1
ping -n 4 127.0.0.1 >nul
goto loop
'@
    'hand-made' = To-Crlf @'
@echo off
rem Trellis demo: aux (node) loop for the overlord, started by the TrellisAux scheduled task (SYSTEM, at startup). Runs the ACTIVE aux slot.
:loop
set TRELLIS_PROTOTYPE_OPEN=1
rem v0.11.0 R75-8: aux runs as SYSTEM, so desktop control (UI Automation helper) starts in this signed-in user's session
set TRELLIS_UIA_USER=me
rem workaround (v0.11.0): aux writes the helper's one-use token file to %TEMP%; SYSTEM's C:\Windows\Temp is unreadable for the user, so use a temp dir the user can read
set TEMP=C:\ProgramData\Trellis\uiatmp
set TMP=C:\ProgramData\Trellis\uiatmp
set SLOT=a
"C:\Program Files\Trellis\bin\node.exe" "C:\ProgramData\Trellis\aux-slot.mjs" > "C:\ProgramData\Trellis\aux-slot.cmd"
call "C:\ProgramData\Trellis\aux-slot.cmd"
set MAIN=C:\ProgramData\Trellis\aux\%SLOT%\packages\aux-node\src\main.ts
rem v1.2.0 M8: the bundle has no packages dir; aux starts from the stripped @trellis JS (older slots keep the old path)
if exist "C:\ProgramData\Trellis\aux\%SLOT%\node_modules\@trellis\aux-node\src\main.js" set MAIN=C:\ProgramData\Trellis\aux\%SLOT%\node_modules\@trellis\aux-node\src\main.js
"C:\Program Files\Trellis\bin\node.exe" "%MAIN%" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config "C:\ProgramData\Trellis\auxconf" --aux-state "C:\ProgramData\Trellis\auxstate" --interval-ms 1000 >> "C:\ProgramData\Trellis\logs\trellis-aux.log" 2>&1
ping -n 4 127.0.0.1 >nul
goto loop
'@ }
$stdBin = 'C:\Program Files\Trellis\bin'; $stdData = 'C:\ProgramData\Trellis'
$askMjs = "`"$stdBin\node.exe`" `"$stdData\aux-slot.mjs`" > `"$stdData\aux-slot.cmd`""; $callSlot = "call `"$stdData\aux-slot.cmd`""
function To-Folders([string]$Text, [string]$BinDir, [string]$Data) { return $Text.Replace($stdBin, $BinDir).Replace($stdData, $Data) }
function Convert-Std([string]$Text) { return Convert-Starter $Text $stdBin $stdData }
# The whole text a conversion must give, made line by line: each line that is not named here stays as it is.
function Get-Converted([string]$Old) {
    return @(foreach ($line in $Old -split "`r`n") {
        if ($line -ceq '@echo off') { $line; 'rem kheira-starter 2' }
        elseif ($line -ceq $askMjs) { "`"$stdBin\trellisd.exe`" ctl slot-dir --cmd > `"$stdData\aux-slot.cmd`" 2>nul"; "if errorlevel 1 $askMjs" }
        else { $line.Replace("$stdData\aux\%SLOT%", '%SLOTDIR%') }
    }) -join "`r`n"
}
function Count-Of([string]$Text, [string]$What) { return [regex]::Matches($Text, [regex]::Escape($What)).Count }
# One character for each byte, so comparing these texts compares the files byte for byte.
$bytes = [System.Text.Encoding]::GetEncoding('iso-8859-1')
function Read-Bytes([string]$Path) { return $bytes.GetString([System.IO.File]::ReadAllBytes($Path)) }
function Get-Backups { return @(Get-ChildItem -LiteralPath $DataDir -Filter 'aux-run.cmd.bak-*' | ForEach-Object { $_.FullName }) }
function Get-Hashes([string[]]$Paths) { return @($Paths | ForEach-Object { "$_ $(Get-TrellisSha256 $_)" }) -join "`n" }

# The folder of the agent part: 'aux' is a reserved name, so only .NET with the \\?\ form makes and sees it (Test-Path does not).
function New-Folder([string]$Name, [bool]$InUse) {
    $d = Get-LongPath (In-Data $Name); $b = Join-TrellisPath $d 'b'
    [void][System.IO.Directory]::CreateDirectory($b)
    [System.IO.File]::WriteAllText((Join-TrellisPath $b 'node.exe'), "node from $Name")
    if ($InUse) { [System.IO.File]::WriteAllText((Join-TrellisPath $d 'state.json'), '{"current":"b"}') }
}
function Get-Folder([string]$Name) {   # what New-Folder made there: 'node from <name>', with '+state'; '' = no such folder
    $d = Get-LongPath (In-Data $Name); if (-not [System.IO.Directory]::Exists($d)) { return '' }
    return (Read-Text (Join-TrellisPath (Join-TrellisPath $d 'b') 'node.exe')) + $(if ([System.IO.File]::Exists((Join-TrellisPath $d 'state.json'))) { '+state' })
}

# A real program that answers 'version' as trellisd does.
$csc = if ($onWindows) { Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe' }
$canBuild = -not $onWindows -or (Test-Path -LiteralPath $csc)
if (-not $canBuild) { Write-Host 'skip the checks that run a kept core (no csc.exe here)' }
function Set-KeptCore([string]$Version) {
    $exe = Join-Path $tmp "core-$Version.exe"; $says = "trellisd $Version (abc1234) windows/amd64"
    if (-not (Test-Path -LiteralPath $exe)) {
        if ($onWindows) {
            [System.IO.File]::WriteAllText("$exe.cs", "class P { static void Main(string[] a) { if (a.Length == 1 && a[0] == `"version`") System.Console.WriteLine(`"$says`"); } }")
            & $csc /nologo "/out:$exe" "$exe.cs" | Out-Null
        } else { [System.IO.File]::WriteAllText($exe, "#!/bin/sh`n[ `"`$1`" = version ] && echo '$says'`n"); & chmod 755 $exe }
    }
    [System.IO.File]::Copy($exe, (Join-Path $Bin 'trellisd.lkg'))
}

$oldVars = @{}
$pathVars = 'DataDir', 'Bin', 'State', 'ConfigDir', 'LogsDir', 'Fleetd', 'PinFile', 'ConfigFile', 'PolicyDir', 'BrowserDir', 'From'
foreach ($v in $pathVars + @('Mode', 'AgentWaitS', 'WaitS', 'RetryS', 'JoinArg', 'Overlord', 'CoreOnly', 'DesktopUser', 'Network', 'Address', 'AuthKeyFile')) { $oldVars[$v] = Get-Variable -Name $v -ValueOnly -ErrorAction SilentlyContinue }
try {
    Use-Machine 'm-empty'
    Try-Check 'MAIN: empty machine: the plan has every step in order and running it writes a starter that asks the core for the slot folder' {
        $p = Get-Plan 'stage'; Run-AgentPart $script:plan
        $text = Read-Text (In-Data 'aux-run.cmd')
        $p -ceq 'slot-file,kept-core,folder,stage,owner-keys,node,folders,account,settings,variables,rights,starter,task' -and $script:err -eq '' -and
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
        $p = Get-Plan 'stage'; Run-AgentPart $script:plan 'kept starter'
        $p -ceq "slot-file,convert-starter,$move,stage,$always" -and $script:err -eq '' -and (Get-TrellisSha256 $setFile) -ceq $h -and
        @($fk.Calls -like 'trellisd ctl agent list *').Count -eq 1 -and @($fk.Calls -like 'trellisd ctl agent create *').Count -eq 0 -and
        @($fk.Calls -like 'register-task *').Count -eq 0 -and (Read-Text (In-Data 'aux-run.cmd')) -ceq 'kept starter' -and (Get-Backups).Count -eq 0
    }
    Try-Check 'a starter without the task is written again' {
        $fk.Tasks.Clear(); $p = Get-Plan 'same'; Run-AgentPart $script:plan
        $p -ceq "slot-file,$move,$always,starter,task" -and $script:err -eq '' -and (Read-Text (In-Data 'aux-run.cmd')).Contains('kheira-starter 2')
    }
    foreach ($c in @(@($false, $false, ',starter,task'), @($true, $false, ',starter,task'), @($false, $true, ',starter'), @($true, $true, ''))) {
        $first = if ($c[0] -and $c[1]) { 'slot-file,convert-starter' } else { 'slot-file' }
        Try-Check "plan with the starter $($c[0]) and the task $($c[1]): '$first', kept core, folder, stage ... rights$($c[2])" {
            (@(Get-AgentPartPlan @{ Stage = $true; Settings = $true; Starter = $c[0]; Task = $c[1] }) -join ',') -ceq "$first,$move,stage,$always$($c[2])"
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

    # Convert-Starter: a starter from before 1.5.0 asks the core too, and every line of the owner stays (ax0 4.5).
    foreach ($s in $shapes.Keys) {
        $old = $shapes[$s]
        Try-Check "Convert-Starter, ${s}: the marker line, the question to the core and the new folder, nothing else changes" {
            $new = Convert-Std $old
            $new -ceq (Get-Converted $old) -and -not $new.Contains('\aux\%SLOT%') -and
            (Count-Of $new 'ctl slot-dir --cmd') -eq 1 -and (Count-Of $new 'rem kheira-starter 2') -eq 1
        }
        Try-Check "Convert-Starter, ${s}: converting it again changes nothing; LF line ends stay LF" {
            $new = Get-Converted $old
            (Convert-Std (Convert-Std $old)) -ceq $new -and (Convert-Std $old.Replace("`r`n", "`n")) -ceq $new.Replace("`r`n", "`n")
        }
        Try-Check "Convert-Starter, ${s}: the owner's own set line and arguments are kept" {
            $own = $old.Replace(":loop`r`n", ":loop`r`nset FOO=bar`r`n").Replace('--interval-ms 1000', '--interval-ms 500'); $new = Convert-Std $own
            $new -ceq (Get-Converted $own) -and $new.Contains("`r`nset FOO=bar`r`n") -and $new.Contains(' --interval-ms 500 ')
        }
        foreach ($c in @(
                @('another command', 'ping -n', "whoami`r`nping -n"), @('no call line', "$callSlot`r`n", ''),
                @('a set line that names the old folder', ":loop`r`n", ":loop`r`nset X=$stdData\aux\state`r`n"),
                @('SLOT set after the call', $callSlot, "$callSlot`r`nset SLOT=b"), @('the old folder in the arguments', '\auxstate"', '\aux\state"'),
                @('a second command in a set line', ":loop`r`n", ":loop`r`nset A=1 & del x`r`n"))) {
            Try-Check "Convert-Starter, $s with $($c[0]) is refused with 6, nothing changed" {
                $odd = $old.Replace($c[1], $c[2]); $odd -cne $old -and (Error-Of { Convert-Std $odd }) -match '^E6: .*nothing was changed'
            }
        }
    }
    Try-Check 'Convert-Starter: an empty file is refused with 6' { (Error-Of { Convert-Std '' }) -match '^E6: .*nothing was changed' }
    Try-Check 'Convert-Starter, hand-made: keeps TRELLIS_PROTOTYPE_OPEN and names the folder of the core three times' {
        $new = Convert-Std $shapes['hand-made']; $new.Contains("`r`nset TRELLIS_PROTOTYPE_OPEN=1`r`n") -and (Count-Of $new '%SLOTDIR%') -eq 3
    }
    Try-Check 'Convert-Starter leaves a starter version 2 alone' { $new = Get-StarterText $stdBin $stdData 'me'; (Convert-Std $new) -ceq $new }

    # Read-Starter and Save-Starter on the disk; character 0xE9 is one byte that is no UTF-8.
    $rene = "Ren$([char]0xE9)"
    Try-Check 'a starter with a byte outside ASCII: only the converted lines differ on the disk; the backup is the old file' {
        Use-Machine 'm-save'; $run = In-Data 'aux-run.cmd'
        $old = $shapes['hand-made'].Replace('rem v1.2.0', "rem $rene v1.2.0").Replace('USER=me', "USER=$rene")
        [System.IO.File]::WriteAllBytes($run, $bytes.GetBytes($old))
        Invoke-Faked { Save-Starter $run (Convert-Std (Read-Starter $run)) }
        $baks = @(Get-Backups)
        (Read-Bytes $run) -ceq (Get-Converted $old) -and $baks.Count -eq 1 -and (Read-Bytes $baks[0]) -ceq $old -and $script:out.Contains($baks[0]) -and
        -not (Test-Path -LiteralPath "$run.new")
    }
    Try-Check 'Save-Starter with the same text writes nothing and makes no backup' {
        Use-Machine 'm-save-same'; $run = In-Data 'aux-run.cmd'; [System.IO.File]::WriteAllText($run, 'same'); $day = [datetime]'2020-01-02'
        [System.IO.File]::SetLastWriteTimeUtc($run, $day); Invoke-Faked { Save-Starter $run 'same' }
        [System.IO.File]::GetLastWriteTimeUtc($run) -eq $day -and @(Get-Backups).Count -eq 0 -and $script:out -ceq ''
    }
    Try-Check 'Get-StarterUser reads the name, also a UTF-8 one; no such line is no name' {
        $utf = $bytes.GetString([System.Text.Encoding]::UTF8.GetBytes("@echo off`r`nset TRELLIS_UIA_USER=$rene`r`n"))
        (Get-StarterUser $shapes['v1.4.7']) -ceq 'me' -and (Get-StarterUser $utf) -ceq $rene -and (Get-StarterUser "@echo off`r`n") -ceq ''
    }
    Try-Check 'Set-StarterUser changes that one line; a file with two or none is refused with 6' {
        $old = $shapes['hand-made']
        (Set-StarterUser $old 'PC\you') -ceq $old.Replace('USER=me', 'USER=PC\you') -and (Get-StarterUser (Set-StarterUser $old $rene)) -ceq $rene -and
        (Code-Of { Set-StarterUser "$old`r`nset TRELLIS_UIA_USER=b" 'you' }) -eq 6 -and (Code-Of { Set-StarterUser '@echo off' 'you' }) -eq 6
    }

    if ($onWindows) {
        # The two cmd lines of the starter for real: `> file 2>nul` then `if errorlevel 1`. Only the stubs can run: X:\bin is replaced.
        Use-Machine 'm-cmd'
        foreach ($d in 'logs', 'uiatmp') { [void][System.IO.Directory]::CreateDirectory((In-Data $d)) }
        [System.IO.File]::WriteAllText((In-Data 'from-core.txt'), "set SLOT=b`nset SLOTDIR=$(In-Data 'dir-from-core')`n")
        [System.IO.File]::WriteAllText((In-Data 'from-mjs.txt'), "set SLOT=a`nset SLOTDIR=$(In-Data 'dir-from-mjs')`n")
        [System.IO.File]::WriteAllText((In-Data 'node-stub.cmd'), "@echo off`r`nif /i `"%~nx1`"==`"aux-slot.mjs`" (type `"$(In-Data 'from-mjs.txt')`") else (>>`"$(In-Data 'ran.txt')`" echo %* user=%TRELLIS_UIA_USER% temp=%TEMP%)`r`n")
        function Run-Starter([string]$CoreLines, [string]$Text = (Get-StarterText 'X:\bin' $DataDir 'me')) {
            $core = In-Data 'core-stub.cmd'; $run = In-Data 'aux-run.cmd'
            [System.IO.File]::WriteAllText($core, "@echo off`r`n$CoreLines`r`n")
            $s = $Text.Replace('"X:\bin\trellisd.exe"', "call `"$core`"").Replace('"X:\bin\node.exe"', "call `"$(In-Data 'node-stub.cmd')`"")
            $s = $s.Replace('goto loop', 'exit /b 0').Replace("ping -n 4 127.0.0.1 >nul`r`n", '')
            if ($s -match 'X:\\bin|goto loop|ping ') { throw 'the starter has another text than expected; not run' }
            [System.IO.File]::WriteAllText($run, $s); [System.IO.File]::Delete((In-Data 'ran.txt'))
            & $env:ComSpec /d /c $run | Out-Null
            return (Read-Text (In-Data 'ran.txt')).Trim()
        }
        function Run-Old([string]$Shape, [string]$CoreLines) {
            return Run-Starter $CoreLines (Convert-Starter (To-Folders $shapes[$Shape] 'X:\bin' $DataDir) 'X:\bin' $DataDir)
        }
        $js = '\node_modules\@trellis\aux-node\src\main.js'
        $rest = "`" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config `"$(In-Data 'auxconf')`" --aux-state `"$(In-Data 'auxstate')`" --interval-ms 1000 user=me temp=$(In-Data 'uiatmp')"
        $fromCore = "`"$(In-Data 'dir-from-core')"; $fromMjs = "`"$(In-Data 'dir-from-mjs')"
        $answers = "type `"$(In-Data 'from-core.txt')`"`r`nexit /b 0"; $exits2 = "echo usage: trellisd ctl 1>&2`r`nexit /b 2"
        Try-Check 'starter under cmd.exe: the folder the core prints is the one that runs' { (Run-Starter $answers) -ceq "$fromCore$js$rest" }
        Try-Check 'starter under cmd.exe: a core that exits 2 (1.4.7) makes it use aux-slot.mjs' { (Run-Starter $exits2) -ceq "$fromMjs$js$rest" }
        Try-Check 'converted v1.4.7 starter under cmd.exe: the folder of the core, else the one of aux-slot.mjs' {
            (Run-Old 'v1.4.7' $answers) -ceq "$fromCore$js$rest" -and (Run-Old 'v1.4.7' $exits2) -ceq "$fromMjs$js$rest"
        }
        # The hand-made one looks for main.js itself: it is there in the folder of the core only.
        $p = "$(In-Data 'dir-from-core')$js"; [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $p)); [System.IO.File]::WriteAllText($p, '')
        Try-Check 'converted hand-made starter under cmd.exe: the folder of the core and its main.js' {
            (Run-Old 'hand-made' $answers) -ceq "$fromCore$js$rest"
        }
        Try-Check 'converted hand-made starter under cmd.exe: a core that exits 2 gives the folder of aux-slot.mjs, without main.js there main.ts' {
            (Run-Old 'hand-made' $exits2) -ceq "$fromMjs\packages\aux-node\src\main.ts$rest"
        }
    } else { Write-Host 'skip the starters run by cmd.exe (not Windows)' }

    Try-Check 'Invoke-Retry answers with the reason itself, without "Exception calling" around it and without a full stop at the end' {
        Use-Machine 'm-retry'; $why = Invoke-Retry { [System.IO.File]::ReadAllText((In-Data 'no-such-file')) }
        $why.Contains('no-such-file') -and $why -notmatch 'Exception calling' -and -not $why.EndsWith('.')
    }

    # The folder gets its new name (ax0 4.3, step 6). It never stops an upgrade: a folder that cannot be renamed stays in use.
    $oldIs = 'node from aux+state'; $newIs = 'node from auxiliary+state'
    foreach ($c in @(   # what is in use of: old folder, new folder ($null = not there); then the two folders after it and the one line
            @('only the old folder: it is renamed with all that is in it', $true, $null, '', $oldIs, 'the folder of the agent part is now '),
            @('only the new folder: untouched, nothing printed', $null, $true, '', $newIs, ''),
            @('no folder: nothing happens', $null, $null, '', '', ''),
            @('both in use: both stay, the old one is called unused', $true, $true, $oldIs, $newIs, '\Waux is unused; '),
            @('a new folder without state.json: both stay, the old one is used', $true, $false, $oldIs, 'node from auxiliary', '\Waux stays in use'))) {
        Try-Check "Move-AgentFolder, $($c[0])" {
            Use-Machine "m-move-$(@($c[0] -split '\W+')[0..3] -join '-')"
            if ($null -ne $c[1]) { New-Folder 'aux' $c[1] }; if ($null -ne $c[2]) { New-Folder 'auxiliary' $c[2] }
            Invoke-Faked { Move-AgentFolder }
            $lines = @($script:out -split "`n" | Where-Object { $_ -ne '' }); $want = if ($c[5] -eq '') { 0 } else { 1 }
            (Get-Folder 'aux') -ceq $c[3] -and (Get-Folder 'auxiliary') -ceq $c[4] -and $lines.Count -eq $want -and $script:out -match $c[5]
        }
    }
    function Test-FolderStays {
        return (Get-Folder 'aux') -ceq $oldIs -and (Get-Folder 'auxiliary') -ceq '' -and (Test-Keys) -and
            @($script:out -split "`n").Count -eq 1 -and $script:out -match 'could not be renamed .*goes on with the old name'
    }
    Try-Check 'a folder that cannot be renamed keeps its name, one line says so and the steps after it run' {
        Use-Machine 'm-held'; New-Folder 'aux' $true
        Invoke-Faked {
            function Rename-AgentFolder { throw 'stub: held' }
            Install-AgentPart -Plan 'folder', 'owner-keys' -Work $work -Agent 'overlord' -User 'me'
        }
        $script:out.Contains('stub: held') -and (Test-FolderStays)
    }
    if ($onWindows) {
        Try-Check 'the same with a file in the old folder that is really open; the next run renames it' {
            Use-Machine 'm-open'; New-Folder 'aux' $true
            $open = [System.IO.File]::OpenRead((Get-LongPath (In-Data 'aux', 'b', 'node.exe')))
            try { Run-AgentPart 'folder', 'owner-keys'; $stays = Test-FolderStays } finally { $open.Dispose() }
            Run-AgentPart 'folder'
            $stays -and (Get-Folder 'aux') -ceq '' -and (Get-Folder 'auxiliary') -ceq $oldIs
        }
    } else { Write-Host 'skip a rename with an open file (Windows only)' }

    # A kept core (trellisd.lkg) that knows only the old folder goes before the rename (ax0 4.3, step 5); the file itself says its version.
    function Test-KeptCore([string]$Says) {   # '' = it must stay with nothing printed, else it must be gone with one line that has these words
        $lkg = Join-Path $Bin 'trellisd.lkg'; $script:answer = $null
        Invoke-Faked { $script:answer = Remove-OldKeptCore }
        if ($script:answer -ne $true) { return $false }
        if ($Says -eq '') { return (Test-Path -LiteralPath $lkg) -and $script:out -ceq '' }
        return -not (Test-Path -LiteralPath $lkg) -and @($script:out -split "`n").Count -eq 1 -and $script:out.Contains($Says)
    }
    Try-Check 'Remove-OldKeptCore without a kept core: nothing happens' {
        Use-Machine 'm-lkg-none'; $script:answer = $null; Invoke-Faked { $script:answer = Remove-OldKeptCore }; $script:answer -eq $true -and $script:out -ceq ''
    }
    Try-Check 'Remove-OldKeptCore: a file that is no program is removed' {
        Use-Machine 'm-lkg-text'; [System.IO.File]::WriteAllText((Join-Path $Bin 'trellisd.lkg'), 'no program'); Test-KeptCore 'it names no version'
    }
    if ($canBuild) {
        foreach ($c in @(@('1.4.7', 'version 1.4.7'), @('dev', 'version dev'), @('1.5.0', ''), @('1.10.0', ''))) {
            Try-Check "Remove-OldKeptCore: a kept core that says $($c[0]) is $(if ($c[1]) { 'removed with one line' } else { 'kept, nothing printed' })" {
                Use-Machine "m-lkg-$($c[0])"; Set-KeptCore $c[0]; Test-KeptCore $c[1]
            }
        }
        Try-Check 'Remove-OldKeptCore: a signature file that names 1.5.0 does not save a 1.4.7 core and stays there' {
            Use-Machine 'm-lkg-sig'; Set-KeptCore '1.4.7'
            $sig = Join-Path $Bin 'trellisd.lkg.sig.json'; [System.IO.File]::WriteAllText($sig, '{"version":"1.5.0"}')
            (Test-KeptCore 'version 1.4.7') -and (Test-Path -LiteralPath $sig)
        }
        Try-Check 'a kept 1.4.7 core that cannot be removed: the folder keeps its name and the steps after it run' {
            Use-Machine 'm-lkg-held'; Set-KeptCore '1.4.7'; New-Folder 'aux' $true
            Invoke-Faked {
                function Invoke-Retry([scriptblock]$Do) { if ("$Do" -match 'Delete') { return 'stub: held' }; [void](& $Do); return '' }
                Install-AgentPart -Plan 'kept-core', 'folder', 'owner-keys' -Work $work -Agent 'overlord' -User 'me'
            }
            (Get-Folder 'aux') -ceq $oldIs -and (Get-Folder 'auxiliary') -ceq '' -and (Test-Keys) -and $script:out -match 'version 1\.4\.7.*stub: held'
        }
        if ($onWindows) {
            Try-Check 'Remove-OldKeptCore: a kept core that is really open stays and the answer is no' {
                Use-Machine 'm-lkg-open'; Set-KeptCore '1.4.7'; $lkg = Join-Path $Bin 'trellisd.lkg'; $script:answer = $null
                $open = New-Object System.IO.FileStream($lkg, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
                try { Invoke-Faked { $script:answer = Remove-OldKeptCore } } finally { $open.Dispose() }
                $script:answer -eq $false -and (Test-Path -LiteralPath $lkg) -and $script:out -match 'version 1\.4\.7.*could not be removed'
            }
        }
    }

    # Install-AgentPart: single steps and failures. It only fails; what was stopped is started again by Install-Trellis (2e).
    Try-Check 'Install-AgentPart stage: one ctl stage of the work files, then owner-keys.json installed' {
        Use-Machine 'm-stage'; Run-AgentPart @('stage', 'owner-keys')
        $script:err -eq '' -and ($fk.Calls -join "`n") -ceq (Get-StageCall) -and (Test-Keys)
    }
    Try-Check 'Install-AgentPart without stage: no ctl stage, owner-keys.json still installed' {
        Use-Machine 'm-same'; Run-AgentPart @('owner-keys')
        $script:err -eq '' -and $fk.Calls.Count -eq 0 -and (Test-Keys)
    }
    $refused = '^E6: .*the agent part was not installed: '
    foreach ($c in @(@('stage', 'StageRc'), @('node', 'SlotRc'), @('account', 'ListRc'), @('account', 'CreateRc'))) {
        Try-Check "Install-AgentPart $($c[0]) with $($c[1]) 1: E6 agent part, no step after it and nothing started" {
            Use-Machine "m-$($c[1])"; $fk[$c[1]] = 1; Run-AgentPart @($c[0], 'owner-keys')
            $script:err -match $refused -and @($fk.Calls -like 'start-*').Count -eq 0 -and -not (Test-Keys) -and
            ($c[1] -ne 'ListRc' -or @($fk.Calls -like 'trellisd ctl agent create *').Count -eq 0)
        }
    }
    Try-Check 'Install-AgentPart failed owner-keys copy: E6 agent part' {
        Use-Machine 'm-keys'; $script:ConfigDir = In-Data 'nodir', 'missing'; Run-AgentPart @('owner-keys')
        $script:err -match $refused -and $fk.Calls.Count -eq 0
    }

    # Restart-Stopped for the install of one user: there the logon task is the core.
    foreach ($c in @(@('Ready', 'start-task TrellisBoot-User'), @('Running', ''))) {
        Try-Check "Restart-Stopped in user mode with the logon task $($c[0]) makes the calls '$($c[1])'" {
            Use-Machine "m-user-$($c[0])"; $script:Mode = 'user'; $fk.Tasks['TrellisBoot-User'] = $c[0]
            Invoke-Faked { Restart-Stopped (Get-StoppedParts $false) }
            ($fk.Calls -join ',') -ceq $c[1]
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

    # Resolve-DesktopUser. $kept tells the kept name from the default one.
    Try-Check 'desktop user: the given name, else the kept one, else the user running the installer' {
        (Resolve-DesktopUser $me $kept) -ceq $me -and (Resolve-DesktopUser '' $kept) -ceq $kept -and ((Resolve-DesktopUser '' '') -split '\\')[-1] -eq $me
    }
    foreach ($c in '"', '%', '&', '|', '<', '>', '^', '!', "`n", "`r") {
        Try-Check "desktop user: a name with character $([int][char]$c) is refused with 2" { (Code-Of { Resolve-DesktopUser "a${c}b" '' }) -eq 2 }
    }
    Try-Check 'desktop user: a kept name is checked too' { (Code-Of { Resolve-DesktopUser '' 'a&b' }) -eq 2 }
    if ($onWindows) { Try-Check 'desktop user: a name that is no account is refused with 2' { (Code-Of { Resolve-DesktopUser 'no-such-user-4711' '' }) -eq 2 } }

    # Stop-AgentTask ends the starter's cmd.exe and the agent part's node.exe, nothing else on the machine.
    function Use-Processes([string]$Name) { Use-Machine $Name; $fk.Tasks['TrellisAux'] = 'Running'; Add-Processes }
    function Add-Processes {
        $run = In-Data 'aux-run.cmd'; $node = Join-Path $Bin 'node.exe'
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

    # 2e. The whole Install-Trellis, without -WhatIf, on the fake machine: the upgrade of a minion from a folder, no join line (ax0 4.3, way 1).
    # The machine has the hand-made starter, the old folder in use, a kept 1.4.7 core and settings of the owner; service and task run.
    function Use-Minion([string]$Name) {
        Use-Machine $Name; $script:From = $upgradeFrom.Dir; $script:code = -1
        $fk.Installed = '1.4.7'; $fk.Service = 'Running'; $fk.Tasks['TrellisAux'] = 'Running'; $fk.Slot = In-Data 'auxiliary', 'b'
        Add-Processes; New-Folder 'aux' $true
        $made = $shapes['hand-made'].Replace('USER=me', "USER=$kept")
        $script:oldStarter = To-Folders $made $Bin $DataDir; $script:newStarter = To-Folders (Get-Converted $made) $Bin $DataDir
        $script:coreToml = @('[fleet]', 'enabled = true', 'hostname = "mini"', 'heartbeat_s = 7', 'control_url = "https://x"', '', '[pane]', 'enabled = true',
            'chromium_path = "C:\\old.exe"', 'chromium_sha256 = "00"', 'replay_days = 9', '') -join "`r`n"
        $script:mine = @{   # what an upgrade must not touch
            $PinFile = '{"realm_id":"r-test","realm_pub":"ab","epoch":3,"overlord_node_key":"k","overlord_host":"ovl"}'
            (Join-Path $Fleetd 'invite') = "inv`n"; (Join-Path $Fleetd 'authkey') = "key`n"
            (In-Data 'core', 'realm', 'pin.json') = 'core pin'; (In-Data 'auxconf', 'agents', 'missioner.toml') = "role = `"mine`"`n"
        }
        foreach ($p in $mine.Keys) { [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $p)); [System.IO.File]::WriteAllText($p, $mine[$p]) }
        $script:mineWas = Get-Hashes @($mine.Keys)
        [System.IO.File]::WriteAllText($ConfigFile, $coreToml); [System.IO.File]::WriteAllText((In-Data 'aux-run.cmd'), $oldStarter)
        if ($canBuild) { Set-KeptCore '1.4.7' }
        Use-ReadyAgent
    }
    function Use-ReadyAgent {   # the agent part says that it is ready as soon as its task starts
        [void][System.IO.Directory]::CreateDirectory($LogsDir); $log = Join-Path $LogsDir 'trellis-aux.log'
        $fk.OnStart = { [System.IO.File]::AppendAllText($log, "aux-node ready`n") }.GetNewClosure()
    }
    function Invoke-Installer { [CmdletBinding(SupportsShouldProcess = $true)] param() Install-Trellis }
    # Refuses to run when a function to fake is missing (an older installer would reach the real service) or a folder is not a temp one.
    # -Group: a run that only an installer with local groups can do; it and every such installer must have the functions of the network side.
    $hasNetwork = (Get-Command $install).Parameters.ContainsKey('Network')
    function Run-Upgrade([switch]$Group) {
        $script:code = -1; $fk.Calls.Clear()
        $toFake = @('Assert-CanInstall', 'Register-BootService') + $(if ($Group -or $hasNetwork) { 'Test-Admin', 'Test-CanAsk', 'Get-LocalNetworkFacts', 'Get-ThisHostName', 'Open-RootStore' })
        foreach ($f in $toFake) {
            if (-not (Get-Command $f -ErrorAction SilentlyContinue)) { throw "not run: this installer has no function $f" }
        }
        foreach ($v in $pathVars) { if (-not (Get-Variable -Name $v -ValueOnly).StartsWith((Join-Path $tmp ''))) { throw "not run: $v is no temp folder" } }
        Invoke-Faked { $script:code = [int]@(Invoke-Installer)[-1] }
    }
    function Test-Mine { return (Get-Hashes @($mine.Keys)) -ceq $mineWas }
    function Read-Run { return Read-Text (In-Data 'aux-run.cmd') }
    function Get-Order {   # the calls whose order matters
        $calls = @($fk.Calls -match '^(stop|start|register|unregister)-|^trellisd ctl stage ')
        return @($calls | ForEach-Object { $_ -replace '^trellisd (ctl stage) .*', '$1' -replace '^(register-task) .*', '$1' }) -join ','
    }
    $upgradeFrom = New-AgentBundle 'upgrade-from'
    $stopped = 'stop-task TrellisAux,stop-process 12,stop-process 11,stop-service TrellisBoot'; $started = 'start-service TrellisBoot,start-task TrellisAux'

    Try-Check 'MAIN: upgrade of a minion without a join line ends with 0 and the link up' {
        Use-Minion 'u-main'; Run-Upgrade
        $script:code -eq 0 -and $script:out.Contains('joined realm r-test: link up, node n1') -and $script:out.Contains("desktop control runs for $kept ")
    }
    Try-Check 'upgrade: pin, invite, key file, the realm of the core and the agent settings are unchanged; the realm is not pinned again' {
        $script:code -eq 0 -and (Test-Mine) -and @($fk.Calls -like 'trellisd realm pin*').Count -eq 0
    }
    Try-Check 'upgrade without a browser in the files: core.toml is unchanged, no backup of it' {
        $script:code -eq 0 -and (Read-Text $ConfigFile) -ceq $coreToml -and @(Get-ChildItem -LiteralPath $ConfigDir -Filter 'core.toml.bak-*').Count -eq 0
    }
    Try-Check 'upgrade: the starter is converted and the old one kept beside it' {
        $script:code -eq 0 -and (Read-Run) -ceq $newStarter -and @(Get-Backups).Count -eq 1 -and (Read-Text @(Get-Backups)[0]) -ceq $oldStarter
    }
    Try-Check 'upgrade: the folder has its new name and node.exe comes from it, the new core is there, the kept 1.4.7 core is gone' {
        $script:code -eq 0 -and (Get-Folder 'aux') -ceq '' -and (Get-Folder 'auxiliary') -ceq $oldIs -and (Read-Text (Join-Path $Bin 'node.exe')) -ceq 'node from aux' -and
        (Read-Text (Join-Path $Bin 'trellisd.exe')) -ceq 'stub trellisd' -and (Read-Text (Join-Path $Bin 'trellis-boot.exe')) -ceq 'stub boot' -and
        (Test-Path -LiteralPath (Join-Path $PolicyDir 'default.cedar')) -and -not (Test-Path -LiteralPath (Join-Path $Bin 'trellisd.lkg'))
    }
    Try-Check 'upgrade: stops task, processes and service, registers the service, stages, starts service and task; the task is not registered again' {
        $script:code -eq 0 -and (Get-Order) -ceq "$stopped,register-service,ctl stage,$started" -and $fk.Calls -ccontains "grant $kept $(In-Data 'uiatmp')"
    }
    Try-Check 'upgrade again with the same files: nothing staged, the starter as it is, no second backup' {
        $fk.Installed = '1.5.0'; Run-Upgrade
        $script:code -eq 0 -and (Get-Order) -ceq "stop-task TrellisAux,stop-service TrellisBoot,register-service,$started" -and
        (Read-Run) -ceq $newStarter -and @(Get-Backups).Count -eq 1 -and (Test-Mine)
    }
    Try-Check 'upgrade with -DesktopUser: the starter names the new user and the rights go to the same one' {
        Use-Minion 'u-user'; $script:DesktopUser = $me; Run-Upgrade
        $script:code -eq 0 -and (Read-Run) -ceq $newStarter.Replace("USER=$kept", "USER=$me") -and $fk.Calls -ccontains "grant $me $(In-Data 'uiatmp')"
    }
    Try-Check 'upgrade with -CoreOnly leaves the agent part alone' {
        Use-Minion 'u-core'; $script:CoreOnly = $true; Run-Upgrade
        $script:code -eq 0 -and (Get-Order) -ceq 'stop-service TrellisBoot,register-service,start-service TrellisBoot' -and
        (Read-Run) -ceq $oldStarter -and (Get-Folder 'aux') -ceq $oldIs
    }
    $upgradeBrowser = New-AgentBundle 'upgrade-browser'; $told = Add-Browser $upgradeBrowser.Dir
    Try-Check 'upgrade with a browser in the files: [pane] keeps replay_days, [fleet] stays as it is' {
        $was = $env:TRELLIS_BROWSER_SHA256, $env:TRELLIS_BROWSER_BIN_SHA256
        $env:TRELLIS_BROWSER_SHA256 = $told.Zip; $env:TRELLIS_BROWSER_BIN_SHA256 = $told.Bin
        try { Use-Minion 'u-browser'; $script:From = $upgradeBrowser.Dir; Run-Upgrade }
        finally { $env:TRELLIS_BROWSER_SHA256 = $was[0]; $env:TRELLIS_BROWSER_BIN_SHA256 = $was[1] }
        $chrome = Join-Path (Join-Path $BrowserDir 'chrome-headless-shell-win64') 'chrome-headless-shell.exe'
        $script:code -eq 0 -and (Test-Path -LiteralPath $chrome) -and
        (Read-Text $ConfigFile) -ceq $coreToml.Replace('C:\\old.exe', $chrome.Replace('\', '\\')).Replace('"00"', "`"$($told.Bin)`"")
    }
    Try-Check 'upgrade after an uninstall that kept the state: [fleet] is written with the key file, starter and task are made' {
        Use-Minion 'u-back'; foreach ($p in $ConfigFile, (In-Data 'aux-run.cmd')) { [System.IO.File]::Delete($p) }
        $fk.Service = ''; $fk.Tasks.Clear(); $fk.Procs = @(); Run-Upgrade
        $script:code -eq 0 -and (Test-Mine) -and (Read-Run).Contains('kheira-starter 2') -and (Get-Order) -ceq "register-service,ctl stage,register-task,$started" -and
        (Read-Text $ConfigFile) -ceq "[fleet]`nenabled = true`nauthkey_file = `"$((Join-Path $Fleetd 'authkey').Replace('\', '\\'))`"`n"
    }
    Try-Check 'upgrade with a starter it does not know: 6, nothing stopped and nothing changed' {
        Use-Minion 'u-odd'; $watch = (In-Data 'aux-run.cmd'), $ConfigFile; [System.IO.File]::AppendAllText($watch[0], "`r`nwhoami`r`n"); $was = Get-Hashes $watch
        Run-Upgrade
        $script:err -match '^E6: .*nothing was changed' -and $fk.Calls.Count -eq 0 -and (Get-Hashes $watch) -ceq $was -and (Test-Mine) -and (Get-Folder 'aux') -ceq $oldIs
    }

    # An error after the stop, from each place it can come from: what ran before runs again, the service first.
    foreach ($c in @(
            @('ctl stage refused', 'stage', '^E6: the agent part was not installed: .*ctl stage refused', { $fk.StageRc = 1 }),
            @('the service cannot be registered', 'register', '^E6: stub', { $fk.RegisterFails = $true }),
            @('a policy file cannot be copied', 'policy', '^E6: cannot write .*default\.cedar.*Run the installer again',
                { [void][System.IO.Directory]::CreateDirectory((Join-Path $PolicyDir 'default.cedar')) }),
            @('node.exe cannot be copied', 'node', '^E6: the agent part was not installed: ', { [void][System.IO.Directory]::CreateDirectory((Join-Path $Bin 'node.exe')) }))) {
        Try-Check "upgrade, $($c[0]): it ends with an error, and service and task run again" {
            Use-Minion "e-$($c[1])"; & $c[3]; Run-Upgrade
            $script:code -eq -1 -and $script:err -match $c[2] -and (Get-Order).EndsWith(",$started") -and (Count-Of (Get-Order) 'start-') -eq 2 -and
            $fk.Service -ceq 'Running' -and $fk.Tasks['TrellisAux'] -ceq 'Running' -and (Test-Mine) -and
            $script:out -match 'the service TrellisBoot was started again' -and $script:out -match 'the task TrellisAux was started again'
        }
        Try-Check "upgrade, $($c[0]), on a machine that had neither service nor task: nothing is started" {
            Use-Minion "n-$($c[1])"; $fk.Service = ''; $fk.Tasks.Clear(); & $c[3]; Run-Upgrade
            $script:code -eq -1 -and $script:err -match $c[2] -and @($fk.Calls -like 'start-*').Count -eq 0
        }
    }
    Try-Check 'upgrade run again after ctl stage refused: it ends with 0, starter and folder are as after one good run' {
        Use-Minion 'u-again'; $fk.StageRc = 1; Run-Upgrade; $first = $script:err; $fk.StageRc = 0; Run-Upgrade
        $first -ne '' -and $script:code -eq 0 -and (Read-Run) -ceq $newStarter -and @(Get-Backups).Count -eq 1 -and (Get-Folder 'auxiliary') -ceq $oldIs
    }
    Try-Check 'upgrade whose agent part does not get ready: 7, and what runs is not started a second time' {
        Use-Minion 'u-notready'; $fk.OnStart = { }; Run-Upgrade
        $script:err -match '^E7: ' -and (Get-Order) -ceq "$stopped,register-service,ctl stage,$started"
    }

    Try-Check 'upgrade: the rights are set after the stop and before a settings file, the starter, the service or the task is written or started' {
        Use-Minion 'u-rights'; foreach ($p in $ConfigFile, (In-Data 'aux-run.cmd')) { [System.IO.File]::Delete($p) }
        Run-Upgrade
        $script:code -eq 0 -and @($fk.Calls -like 'protect *').Count -eq 1 -and $fk.Calls -ccontains "protect $(Resolve-DesktopUser '' '')" -and
        @($fk.AtProtect.There).Count -eq 0 -and @($fk.AtProtect.Before -notmatch '^stop-').Count -eq 0 -and @($fk.AtProtect.Before -match '^stop-service ').Count -eq 1
    }
    Try-Check 'upgrade with -CoreOnly sets the rights too, with no desktop user' {
        Use-Minion 'u-rights-core'; $script:CoreOnly = $true; Run-Upgrade
        $script:code -eq 0 -and @($fk.Calls -like 'protect *').Count -eq 1 -and $fk.Calls -ccontains 'protect '
    }

    # 2f. The rights of the data folder. Get-WantedRights is pure: what a folder has in, what it must get out.
    $sy = 'S-1-5-18'; $ba = 'S-1-5-32-544'; $bu = 'S-1-5-32-545'; $ti = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    $u1 = 'S-1-5-21-1-2-3-1001'; $u2 = 'S-1-5-21-1-2-3-1002'
    function New-Ace([string]$Sid, [int]$Mask, [string]$Flags = 'OICI', [switch]$Deny) { return @{ Sid = $Sid; Mask = $Mask; Deny = [bool]$Deny; Flags = $Flags } }
    $full = @((New-Ace $sy 0x1F01FF), (New-Ace $ba 0x1F01FF))
    $programData = $full + @((New-Ace 'S-1-3-0' 0x1F01FF 'OICIIO'), (New-Ace $bu 0x1200A9), (New-Ace $bu 0x116 'CI'))
    $base = '(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)'
    function Is-Left($R, [bool]$Owner = $false) { return $R.Sddl -ceq '' -and $R.SetOwner -eq $Owner }
    Try-Check 'wanted rights: what ProgramData hands down becomes SYSTEM and Administrators full, Users read and run, nothing inherited' {
        $r = Get-WantedRights $ba $programData @(); $r.Sddl -eq "D:PAI$base" -and $r.SetOwner -eq $false
    }
    Try-Check 'wanted rights: tighter rights are left alone; an owner that is not trusted is replaced all the same' {
        (Is-Left (Get-WantedRights $sy $full @())) -and (Is-Left (Get-WantedRights $u1 $full @()) $true) -and
        (Is-Left (Get-WantedRights $ba ($full + @(New-Ace $bu 0x1200A9)) @())) -and
        (Is-Left (Get-WantedRights $ba ($full + @((New-Ace 'S-1-3-0' 0x1F01FF 'OICIIO'), (New-Ace 'S-1-3-4' 0x1F01FF))) @())) -and
        (Is-Left (Get-WantedRights $ti ($full + @(New-Ace $ti 0x1F01FF)) @()))
    }
    foreach ($m in 0x2, 0x4, 0x10, 0x40, 0x100, 0x10000, 0x40000, 0x80000, 0x40000000, 0x10000000, 0x1F01FF) {
        Try-Check "wanted rights: the right 0x$($m.ToString('x')) for Everyone is a write right" {
            (Get-WantedRights $ba ($full + @(New-Ace 'S-1-1-0' $m)) @()).Sddl -eq "D:PAI$base"
        }
    }
    Try-Check 'wanted rights: read and run for Everyone, also in the generic form, is no write right' {
        (Is-Left (Get-WantedRights $ba ($full + @((New-Ace 'S-1-1-0' 0x1200A9), (New-Ace 'S-1-1-0' 0xA0000000 'OICIIO'))) @()))
    }
    Try-Check 'wanted rights: a deny, the writer of the folder and a reader stay, the writes of others go' {
        $have = $programData + @((New-Ace $u1 0x1301BF), (New-Ace $u2 0x1200A9 'CI'), (New-Ace 'S-1-1-0' 0x1301BF), (New-Ace $u2 0x2 '' -Deny))
        (Get-WantedRights $ba $have @($u1)).Sddl -eq "D:PAI(D;;0x2;;;$u2)$base(A;OICI;0x1301bf;;;$u1)(A;CI;0x1200a9;;;$u2)" -and
        (Get-WantedRights $ba $have @()).Sddl -eq "D:PAI(D;;0x2;;;$u2)$base(A;CI;0x1200a9;;;$u2)"
    }
    Try-Check 'wanted rights: a deny against SYSTEM or Administrators goes from an open folder' {
        $have = $programData + @((New-Ace $ba 0x1F01FF 'OICI' -Deny), (New-Ace $sy 0x2 '' -Deny))
        (Get-WantedRights $ba $have @()).Sddl -eq "D:PAI$base"
    }
    Try-Check 'wanted rights: a folder whose only other writer is its own one is left alone' {
        Is-Left (Get-WantedRights $ba ($full + @((New-Ace $bu 0x1200A9), (New-Ace $u1 0x1301BF))) @($u1))
    }

    # Real folders on Windows: a parent with the rights of C:\ProgramData, under the temp folder. The user who runs this test is the
    # ordinary user. Making Administrators the owner needs an Administrator, so that one call is a fake that records the folder.
    if (-not $onWindows) { Write-Host 'skip the checks of real folder rights (not Windows)' }
    else {
    $mySid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $myName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $isAdmin = Test-Admin
    if ($isAdmin) { Write-Host 'skip the checks that a write is refused (this test runs as Administrator)' }
    $rightsDir = Join-Path $tmp 'rights'; $script:owned = New-Object System.Collections.ArrayList; $links = New-Object System.Collections.ArrayList
    $trustedWas = Get-Variable -Name TrustedSids -ValueOnly -ErrorAction SilentlyContinue
    function New-ProgramData([string]$Name) {
        $pd = Join-Path $rightsDir $Name; [void][System.IO.Directory]::CreateDirectory($pd)
        & icacls.exe $pd /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-3-0:(OI)(CI)(IO)F' '*S-1-5-32-545:(OI)(CI)RX' /Q | Out-Null
        & icacls.exe $pd /grant '*S-1-5-32-545:(CI)(WD,AD,WEA,WA)' /Q | Out-Null
        return $pd
    }
    function Get-Security([string]$Path) {   # not Get-Acl: Windows PowerShell started from pwsh cannot load it
        $i = if ([System.IO.Directory]::Exists($Path)) { New-Object System.IO.DirectoryInfo $Path } else { New-Object System.IO.FileInfo $Path }
        if ($i.PSObject.Methods['GetAccessControl']) { return $i.GetAccessControl() }
        return [System.IO.FileSystemAclExtensions]::GetAccessControl($i)
    }
    function Get-Sddl([string]$Path) { return (Get-Security $Path).GetSecurityDescriptorSddlForm('Access') }
    function Get-Rules([string]$Path) { return @((Get-Security $Path).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) }
    function Can-Create([string]$Folder) {
        $p = Join-TrellisPath $Folder ('t-' + [guid]::NewGuid().ToString('N'))   # Join-Path in 5.1 fails on the \\?\ form
        try { [System.IO.File]::WriteAllText($p, 'x') } catch [System.UnauthorizedAccessException] { return $false }
        [System.IO.File]::Delete($p); return $true
    }
    function Invoke-Rights([scriptblock]$Do) {
        function Set-FolderOwner([string]$Path) { [void]$script:owned.Add($Path) }
        $script:err = ''; $said = New-Object System.Collections.ArrayList
        try { & $Do 6>&1 | ForEach-Object { [void]$said.Add("$_") } } catch { $script:err = $_.Exception.Message }
        $script:out = $said -join "`n"
    }
    function Get-Warning { return @($script:out -split "`n" | Where-Object { $_.Contains('WARNING: not owned by SYSTEM, Administrators or TrustedInstaller') }) }
    function New-Junction([string]$Path, [string]$Target) {
        [void][System.IO.Directory]::CreateDirectory($Target); New-Item -ItemType Junction -Path $Path -Target $Target | Out-Null; [void]$links.Add($Path)
    }
    try {
        $script:DataDir = Join-Path (New-ProgramData 'main') 'Trellis'
        foreach ($d in 'auxconf\agents', 'policy', 'logs', 'auxstate', 'uiatmp', 'agents\a1', 'ws', 'get') { [void][System.IO.Directory]::CreateDirectory((Join-Path $DataDir $d)) }
        $ui = Join-Path $DataDir 'uiatmp'; $home1 = Join-Path $DataDir 'agents\a1'; $tight = Join-Path $DataDir 'get'
        & icacls.exe $ui /grant "*${mySid}:(OI)(CI)M" /Q | Out-Null
        & icacls.exe $home1 /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' "*${mySid}:(OI)(CI)F" /Q | Out-Null
        & icacls.exe $tight /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*${mySid}:(OI)(CI)RX" /Q | Out-Null
        $planted = @('auxconf\auxiliary.toml', 'policy\p.cedar' | ForEach-Object { Join-Path $DataDir $_ })
        $theirs = @('agents\a1\own.txt', 'uiatmp\u.tok', 'ws\w.txt' | ForEach-Object { Join-Path $DataDir $_ })
        foreach ($f in $planted + $theirs) { [System.IO.File]::WriteAllText($f, 'planted') }
        $guarded = @($DataDir) + @('auxconf', 'auxconf\agents', 'policy', 'logs', 'auxstate' | ForEach-Object { Join-Path $DataDir $_ })
        $tightWas = Get-Sddl $tight; $homeWas = Get-Sddl $home1
        Try-Check 'MAIN: before the step an ordinary user can create a file in the data folder and in auxconf' {
            (Can-Create $DataDir) -and (Can-Create (Join-Path $DataDir 'auxconf'))
        }
        Invoke-Rights { Protect-DataFolder $myName }
        Try-Check 'MAIN: after the step an ordinary user cannot create a file in the data folder, auxconf, auxconf\agents, policy, logs or auxstate' {
            $script:err -eq '' -and ($isAdmin -or @($guarded | Where-Object { Can-Create $_ }).Count -eq 0)
        }
        Try-Check 'after the step the data folder has SYSTEM and Administrators full and Users read and run, and inherits nothing' {
            $rules = Get-Rules $DataDir
            (Get-Security $DataDir).AreAccessRulesProtected -and $rules.Count -eq 3 -and
            (@($rules | ForEach-Object { "$($_.IdentityReference.Value)=$([int]$_.FileSystemRights)" } | Sort-Object) -join ' ') -ceq 'S-1-5-18=2032127 S-1-5-32-544=2032127 S-1-5-32-545=1179817'
        }
        Try-Check 'after the step the desktop user can still write in uiatmp, and Users cannot' {
            $script:err -eq '' -and (Can-Create $ui) -and @(Get-Rules $ui | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-32-545' -and ([int]$_.FileSystemRights -band 0x116) }).Count -eq 0
        }
        Try-Check 'the agent home and a folder with tighter rights keep their rights exactly; the home is still written by its agent' {
            $script:err -eq '' -and (Get-Sddl $tight) -ceq $tightWas -and (Get-Sddl $home1) -ceq $homeWas -and (Can-Create $home1)
        }
        Try-Check 'the step gives the folders to the Administrators and says that an editor needs them now' {
            $script:owned -contains $DataDir -or @($script:owned -replace '^\\\\\?\\', '') -contains $DataDir
        }
        Try-Check 'one line says to start the editor as Administrator' { @($script:out -split "`n" | Where-Object { $_.Contains('start the editor as Administrator') }).Count -eq 1 }
        Try-Check 'files that were planted are named in one warning and stay; files of the agent and of the desktop user are not named' {
            $w = @(Get-Warning)
            $w.Count -eq 1 -and @($planted | Where-Object { -not $w[0].Contains($_) }).Count -eq 0 -and $w[0].EndsWith('Nothing was deleted.') -and -not $w[0].Contains('\\?\') -and
            @($theirs | Where-Object { $w[0].Contains($_) }).Count -eq 0 -and @($planted + $theirs | Where-Object { -not [System.IO.File]::Exists($_) }).Count -eq 0
        }
        Try-Check 'run again with no desktop user named (-CoreOnly): the desktop user keeps uiatmp' {
            Invoke-Rights { Protect-DataFolder '' }; $script:err -eq '' -and (Can-Create $ui)
        }
        Try-Check 'files of trusted accounts only: no warning and no owner is changed' {
            $script:TrustedSids = @($trustedWas) + $mySid; $script:owned.Clear()
            try { Invoke-Rights { Protect-DataFolder $myName } } finally { $script:TrustedSids = $trustedWas }
            $script:err -eq '' -and @(Get-Warning).Count -eq 0 -and $script:owned.Count -eq 0
        }
        Try-Check 'another -DesktopUser: the one before loses the write right on uiatmp' {
            Invoke-Rights { Protect-DataFolder 'NT AUTHORITY\LOCAL SERVICE' }; $script:err -eq '' -and ($isAdmin -or -not (Can-Create $ui))
        }

        foreach ($c in @(@('the data folder', ''), @('a folder directly in it', 'auxconf'), @('auxconf\agents', 'auxconf\agents'))) {
            Try-Check "Assert-NoUserLinks: $($c[0]) as a link made by an ordinary user is refused with 6, a trusted one is accepted" {
                $pd = New-ProgramData "link-$($c[1] -replace '\\', '-')"; $script:DataDir = Join-Path $pd 'Trellis'
                $at = if ($c[1]) { Join-Path $DataDir $c[1] } else { $DataDir }
                [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $at)); $target = Join-Path $pd 'elsewhere'; New-Junction $at $target; $was = Get-Sddl $target
                $no = Error-Of { Assert-NoUserLinks }
                $script:TrustedSids = @($trustedWas) + $mySid
                try { $yes = Error-Of { Assert-NoUserLinks } } finally { $script:TrustedSids = $trustedWas }
                $no -match '^E6: .*nothing was changed' -and $yes -eq '' -and (Get-Sddl $target) -ceq $was
            }
        }
        Try-Check 'a file that goes away while the step walks the folders does not stop it' {
            $script:DataDir = Join-Path (New-ProgramData 'gone') 'Trellis'; [void][System.IO.Directory]::CreateDirectory((Join-Path $DataDir 'auxstate'))
            $gone = Join-Path $DataDir 'auxstate\node.db-journal'; [System.IO.File]::WriteAllText($gone, 'x')
            & icacls.exe $gone /grant "*${mySid}:F" /Q | Out-Null   # so that it can still be deleted when its folder is closed
            Invoke-Rights {
                function Get-PathOwner([string]$Path) {
                    if ($Path.EndsWith('node.db-journal')) { [System.IO.File]::Delete($Path); throw (New-Object System.IO.FileNotFoundException 'gone') }
                    return 'S-1-5-18'
                }
                Protect-DataFolder ''
            }
            $script:err -eq '' -and -not [System.IO.File]::Exists($gone)
        }
        Try-Check 'a data folder that an Administrator made a link: the step closes the folder it points to' {
            $pd = New-ProgramData 'moved'; $script:DataDir = Join-Path $pd 'Trellis'; $target = Join-Path $pd 'elsewhere'; New-Junction $DataDir $target
            $script:TrustedSids = @($trustedWas) + $mySid
            try { Invoke-Rights { Assert-NoUserLinks; Protect-DataFolder $myName } } finally { $script:TrustedSids = $trustedWas }
            $script:err -eq '' -and (Get-Security $target).AreAccessRulesProtected -and
            @(Get-Rules $target | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-32-545' -and ([int]$_.FileSystemRights -band 0x116) }).Count -eq 0
        }
        Try-Check 'a link further down is not followed and is named in the warning' {
            $pd = New-ProgramData 'deep'; $script:DataDir = Join-Path $pd 'Trellis'
            [void][System.IO.Directory]::CreateDirectory((Join-Path $DataDir 'auxstate\x'))
            $target = Join-Path $pd 'elsewhere'; $link = Join-Path $DataDir 'auxstate\x\skills'; New-Junction $link $target
            $inside = Join-Path $target 'inside.txt'; [System.IO.File]::WriteAllText($inside, 'x'); $was = Get-Sddl $target
            Invoke-Rights { Assert-NoUserLinks; Protect-DataFolder $myName }
            $w = @(Get-Warning)
            $script:err -eq '' -and (Get-Sddl $target) -ceq $was -and $w.Count -eq 1 -and $w[0].Contains($link) -and -not $w[0].Contains('inside.txt')
        }
        Try-Check 'a folder with the reserved name aux is closed with the rest, and a second run changes no rights' {
            $pd = New-ProgramData 'aux'; $script:DataDir = Join-Path $pd 'Trellis'
            foreach ($d in 'auxconf', 'uiatmp') { [void][System.IO.Directory]::CreateDirectory((Join-Path $DataDir $d)) }
            & icacls.exe (Join-Path $DataDir 'uiatmp') /grant "*${mySid}:(OI)(CI)M" /Q | Out-Null
            $old = Get-LongPath (Join-Path $DataDir 'aux'); [void][System.IO.Directory]::CreateDirectory((Join-TrellisPath $old 'b'))
            $all = @($DataDir, (Join-Path $DataDir 'auxconf'), (Join-Path $DataDir 'uiatmp'), $old, (Join-TrellisPath $old 'b'))
            try {
                Invoke-Rights { Protect-DataFolder $myName }; $first = $script:err; $was = @($all | ForEach-Object { Get-Sddl $_ }) -join ' '
                Invoke-Rights { Protect-DataFolder $myName }
                $first -eq '' -and $script:err -eq '' -and ($isAdmin -or -not (Can-Create (Join-TrellisPath $old 'b'))) -and (@($all | ForEach-Object { Get-Sddl $_ }) -join ' ') -ceq $was
            } finally {   # icacls before the delete; Remove-Item does not see a folder named aux
                & icacls.exe $pd /grant "*${mySid}:(OI)(CI)F" /T /C /Q | Out-Null
                [System.IO.Directory]::Delete($old, $true)
            }
        }
        Try-Check '-Check as an ordinary user: a folder he may not list is passed over without an error, an open one beside it is named' {
            $pd = New-ProgramData 'unlisted'; $script:DataDir = Join-Path $pd 'Trellis'
            $closed = Join-Path $DataDir 'core'; $open = Join-Path $DataDir 'logs'
            foreach ($d in $closed, $open) { [void][System.IO.Directory]::CreateDirectory($d) }
            & icacls.exe $DataDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /Q | Out-Null
            & icacls.exe $open /grant '*S-1-5-32-545:(OI)(CI)M' /Q | Out-Null
            & icacls.exe $closed /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
            $script:TrustedSids = @($trustedWas) + $mySid
            try { $found = @(Get-OpenFolders) } finally { $script:TrustedSids = $trustedWas }
            ($found -join '|') -ceq $open
        }
        Try-Check '-Check: a folder whose rights this account cannot even read is passed over without an error' {
            $pd = New-ProgramData 'unreadable'; $script:DataDir = Join-Path $pd 'Trellis'; $blind = Join-Path $DataDir 'config'
            [void][System.IO.Directory]::CreateDirectory($blind)
            & icacls.exe $DataDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' "*${mySid}:(OI)(CI)F" /Q | Out-Null
            # OWNER RIGHTS with no read: the owner loses the reading of the rights that Windows otherwise gives him.
            & icacls.exe $blind /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-3-4:(S)' /Q | Out-Null
            $script:TrustedSids = @($trustedWas) + $mySid
            try {
                if (-not $isAdmin -and (Error-Of { Get-PathSecurity $blind }) -eq '') { return $false }   # the folder is not what this check needs
                @(Get-OpenFolders).Count -eq 0
            } finally { $script:TrustedSids = $trustedWas; [System.IO.Directory]::Delete($blind) }
        }
        Try-Check 'Write-TrellisFile: a .new file that another account planted does not hand its rights on' {
            $p = Join-Path (New-ProgramData 'planted-new') 'x.toml'; [System.IO.File]::WriteAllText("$p.new", 'planted')
            & icacls.exe "$p.new" /grant '*S-1-1-0:F' /Q | Out-Null
            Write-TrellisFile $p 'body'
            [System.IO.File]::ReadAllText($p) -ceq 'body' -and @(Get-Rules $p | Where-Object { $_.IdentityReference.Value -eq 'S-1-1-0' }).Count -eq 0
        }
    } finally {
        # The rights back first: a link cannot be deleted out of a folder that is closed.
        if (Test-Path -LiteralPath $rightsDir) { & icacls.exe $rightsDir /grant "*${mySid}:(OI)(CI)F" /T /C /Q | Out-Null }
        foreach ($l in $links) { if ([System.IO.Directory]::Exists($l)) { [System.IO.Directory]::Delete($l) } }
    }
    }

    # 2g. A group on a local network (docs/v1.5.0/ax20-tailscale-optional.md D6; screens 1, 2a, 2d, 2e and 3). First the functions that
    # only calculate. The texts are compared whole; the main block puts 'trellis install: ' before the first line.
    function Join-Lines { return $args -join "`n" }
    $say3a = Join-Lines 'Windows treats this network (Wi-Fi "HomeNet") as Public,' 'so other devices cannot reach Kheira here. Nothing was installed.' `
        '  If this is your home or office network, mark it as private:' '    Settings > Network & internet > Wi-Fi > HomeNet > Private network' `
        '  then run the installer again. Kheira never changes this setting itself.'
    function Get-Say3b([string]$Found) {
        return Join-Lines 'this machine has no address on a private network' "($Found). Nothing was installed." `
            '  A group on a local network must never be open to the internet.' '  Choose Tailscale instead, or connect this machine to your own network.'
    }
    function Get-Say3c([int]$Port, [string]$Program) {
        $first = "port $Port on this machine is used by another program"
        $first = if ($Program) { Join-Lines $first "($Program). Nothing was installed." } else { Join-Lines "$first." 'Nothing was installed.' }
        return Join-Lines $first '  Kheira needs ports 4443 and 4222. Stop that program, then run the' '  installer again.'
    }
    $say3dLocal = Join-Lines 'this group already uses Tailscale. A group cannot change' 'to a local network in this version. Nothing was changed.' `
        '  To go on with this group, run the installer again without -Network.' '  To start a group on a local network, install Kheira as a main machine' `
        '  on a machine that is in no group yet.'
    $say3dTailscale = Join-Lines 'this group already uses a local network. A group cannot' 'change to Tailscale in this version. Nothing was changed.' `
        '  To go on with this group, run the installer again without -Network.' '  To start a Tailscale group, install Kheira as a main machine on a' `
        '  machine that is in no group yet.'
    $say3e = Join-Lines 'a main machine on a local network needs an Administrator' 'window. Nothing was installed.' `
        '  Close this window. Press Start, type PowerShell, choose' '  "Run as administrator", and run the installer again.'
    $askKind = 'Type 1 or 2 and press Enter [1]'; $askAddress = 'Which one do your other machines use? [1]'
    $say1a = Join-Lines '' 'How will your machines reach this main machine?' '' `
        '  1  Tailscale       Machines can be anywhere. Needs a Tailscale account.' '  2  Local network   Machines in the same home or office network.' `
        '                     No account. Machines talk to each other only on' '                     your own network.' '' "<asked> $askKind"
    $say1aAddress = Join-Lines '' 'This machine has 2 addresses on a private network:' '' '  1  192.168.1.20   Ethernet' '  2  10.8.0.3       OpenVPN TAP' '' "<asked> $askAddress"
    $say1b = 'trellis install: using 192.168.1.20 (Ethernet), network 192.168.1.0/24'
    $say1c = Join-Lines 'trellis install: no -Network given and nobody to ask: using Tailscale, as before' '(a script chooses with  -Network local  or  -Network tailscale )'
    $trusts = "trellis install: this machine now trusts Kheira's own certificate"
    $say2aRest = Join-Lines $trusts '                 (removed again by install.ps1 -Uninstall)' 'trellis install: main machine installed. Connection: local network'
    $say2a = Join-Lines 'trellis install: firewall: 2 rules added, private networks only' '                 (Kheira pages 4443, Kheira machines 4222, from 192.168.1.0/24)' $say2aRest
    # 60s on a real machine: $WaitS is 1 here.
    $say2d = Join-Lines 'trellis install: installed; waiting up to 1s for ngom-pc (192.168.1.20)' 'trellis install: joined: this machine is connected to ngom-pc'
    $say2e = Join-Lines 'cannot reach the main machine at 192.168.1.20 (ngom-pc).' '  Check that it is switched on, that both machines are on the same network,' `
        '  and that its firewall lets this machine in. Kheira keeps trying.' '  If the main machine has a new address, run here as Administrator:' '    trellisd realm set-address <new address>'
    # Letter by letter: IndexOf and EndsWith alone compare as the language of the machine does, and line ends can get lost in that.
    function Find-At([string]$Text, [string]$What) { return $Text.IndexOf($What, [System.StringComparison]::Ordinal) }
    function Test-End([string]$Text, [string]$What) { return $Text.EndsWith($What, [System.StringComparison]::Ordinal) }

    foreach ($c in @(
            @('192.168.1.20', 24, '192.168.1.0/24'), @('172.20.5.6', 20, '172.20.0.0/20'), @('10.8.0.3', 8, '10.0.0.0/8'), @('10.8.0.3', 32, '10.8.0.3/32'),
            @('172.31.255.254', 12, '172.16.0.0/12'), @('192.168.200.1', 16, '192.168.0.0/16'), @('172.32.0.1', 16, ''), @('172.16.0.1', 11, ''),
            @('203.0.113.7', 24, ''), @('100.64.0.1', 10, ''), @('192.168.1.1', 15, ''), @('10.0.0.1', 7, ''), @('10.0.0.1', 0, ''), @('169.254.3.4', 16, ''), @('127.0.0.1', 8, ''))) {
        Try-Check "Get-PrivateNetwork $($c[0])/$($c[1]) is '$($c[2])'" { [string](Get-PrivateNetwork $c[0] $c[1]) -ceq $c[2] }
    }
    foreach ($c in @(@('NGOM_PC.lan', 'ngom-pc'), @('DESKTOP-1', 'desktop-1'), @('a b.c.d', 'a-b'), @("B$([char]0xDC)RO", 'b-ro'), @(('X9' * 35), ('x9' * 31 + 'x')))) {
        Try-Check "ConvertTo-MachineName of a name with $($c[0].Length) characters is $($c[1])" { (ConvertTo-MachineName $c[0]) -ceq $c[1] }
    }

    # Every step of a plan as one text, so that a plan is compared as a whole.
    function Show-Plan([object[]]$Steps) {
        return @(foreach ($s in $Steps) {
            switch ($s.Do) {
                'stop' { "stop $($s.Code) $($s.Say)" }
                'ask' { "ask $(@($s.Addresses | ForEach-Object { $_.Address }) -join ',')" }
                'use' { "use $($s.Address) $($s.Adapter) $($s.Network)" }
                'config' { "config $(@($s.Subnets) -join ',')" }
                'firewall' { "firewall $(@($s.Rules | ForEach-Object { "$($_.Name) $($_.Port) from $(@($_.From) -join ',')" }) -join '; ')" }
                'certificate' { "certificate $($s.File)$($s.Name)" }
                'rule' { "rule $($s.Name)" }
                default { "unknown step $($s.Do)" }
            }
        }) -join '|'
    }
    function New-Address([string]$Address, [int]$Prefix = 24, [string]$Adapter = 'Ethernet', [string]$Network = 'HomeNet', [string]$Category = 'Private') {
        return @{ Address = $Address; Prefix = $Prefix; Adapter = $Adapter; Network = $Network; Category = $Category }
    }
    $atHome = New-Address '192.168.1.20'; $vpn = New-Address '10.8.0.3' 24 'OpenVPN TAP' 'Office'; $internet = New-Address '203.0.113.7' 24 'Cable' 'ISP' 'Public'
    $wifi = New-Address '192.168.1.20' 24 'Wi-Fi' 'HomeNet' 'Public'; $publicVpn = New-Address '10.8.0.3' 24 'OpenVPN TAP' 'Office' 'Public'
    $httpd = @(@{ Port = 4443; Program = 'httpd.exe' })
    function Plan-Local([object[]]$Addresses, [hashtable]$More = @{}) {
        $found = @{ Admin = $true; Mode = 'system'; Address = ''; CanAsk = $false; Addresses = $Addresses; TakenPorts = @() }
        foreach ($k in $More.Keys) { $found[$k] = $More[$k] }
        return Show-Plan @(Get-LocalNetworkPlan $found)
    }
    $caCrt = Join-TrellisPath (Join-TrellisPath $State 'lan') 'ca.crt'
    function Get-WantSteps([string]$From) { return "config $From|firewall Kheira pages 4443 from $From; Kheira machines 4222 from $From|certificate $caCrt" }
    $useHome = "use 192.168.1.20 Ethernet 192.168.1.0/24|$(Get-WantSteps '192.168.1.0/24')"; $useVpn = "use 10.8.0.3 OpenVPN TAP 10.8.0.0/24|$(Get-WantSteps '10.8.0.0/24')"
    $askTwo = 'ask 192.168.1.20,10.8.0.3'
    foreach ($c in @(   # what it is, the addresses, what else was found, the whole plan
            @('one address: it is used', @($atHome), @{}, $useHome),
            @('one address and somebody to ask: nothing is asked', @($atHome), @{ CanAsk = $true }, $useHome),
            @('one private address beside a public one: the private one', @($internet, $atHome), @{ CanAsk = $true }, $useHome),
            @('two addresses and somebody to ask', @($atHome, $internet, $vpn), @{ CanAsk = $true }, $askTwo),
            @('two addresses and -Address', @($atHome, $vpn), @{ CanAsk = $true; Address = '10.8.0.3' }, $useVpn),
            @('two addresses, -Address and nobody to ask', @($atHome, $vpn), @{ Address = '192.168.1.20' }, $useHome),
            @('a public address only', @($internet), @{ CanAsk = $true }, "stop 3 $(Get-Say3b 'found only 203.0.113.7')"),
            @('two addresses, none of them private', @($internet, (New-Address '100.64.0.1' 10)), @{}, "stop 3 $(Get-Say3b 'found only 203.0.113.7, 100.64.0.1')"),
            @('no address at all', @(), @{ CanAsk = $true }, "stop 3 $(Get-Say3b 'found none')"),
            @('a network that Windows calls Public', @($wifi), @{ CanAsk = $true }, "stop 3 $say3a"),
            @('the chosen address is on a Public network', @($wifi, $vpn), @{ Address = '192.168.1.20' }, "stop 3 $say3a"),
            @('a Public network on the address that is not chosen', @($atHome, $publicVpn), @{ Address = '192.168.1.20' }, $useHome),
            @('two addresses, one of them on a Public network: asked all the same', @($atHome, $publicVpn), @{ CanAsk = $true }, $askTwo),
            @('a domain network', @(New-Address '192.168.1.20' 24 'Ethernet' 'corp' 'DomainAuthenticated'), @{}, $useHome),
            @('a network that Windows gives no category', @(New-Address '192.168.1.20' 24 'Ethernet' '' ''), @{}, $useHome),
            @('port 4443 in use', @($atHome), @{ TakenPorts = $httpd }, "stop 3 $(Get-Say3c 4443 'httpd.exe')"),
            @('port 4222 in use', @($atHome), @{ TakenPorts = @(@{ Port = 4222; Program = 'nats-server.exe' }) }, "stop 3 $(Get-Say3c 4222 'nats-server.exe')"),
            @('port 4222 in use by a program that is not known', @($atHome), @{ TakenPorts = @(@{ Port = 4222; Program = '' }) }, "stop 3 $(Get-Say3c 4222 '')"),
            @('no Administrator', @($atHome), @{ Admin = $false }, "stop 3 $say3e"),
            @('no Administrator, and all the rest is wrong too', @($internet), @{ Admin = $false; Mode = 'user'; Address = '10.9.9.9'; TakenPorts = $httpd }, "stop 3 $say3e"),
            @('a Public network before a port in use', @($wifi), @{ TakenPorts = $httpd }, "stop 3 $say3a"))) {
        Try-Check "Get-LocalNetworkPlan, $($c[0])" { (Plan-Local $c[1] $c[2]) -ceq $c[3] }
    }
    foreach ($c in @(   # the interface has no exact words for these: the code, one step, and what the text must name
            @('an install for one user', @($atHome), @{ Mode = 'user' }, 'system'),
            @('an install for one user on a machine without a private address', @($internet), @{ Mode = 'user' }, 'system'),
            @('two addresses and nobody to ask', @($atHome, $vpn), @{}, '-Address'),
            @('an -Address this machine does not have', @($atHome), @{ Address = '192.168.1.99' }, '192.168.1.99'),
            @('the same with two addresses and somebody to ask', @($atHome, $vpn), @{ Address = '192.168.1.99'; CanAsk = $true }, '192.168.1.99'),
            @('an -Address that is there and public', @($atHome, $internet), @{ Address = '203.0.113.7' }, '203.0.113.7'),
            @('an unknown -Address before a Public network', @($wifi), @{ Address = '192.168.1.99' }, '192.168.1.99'))) {
        Try-Check "Get-LocalNetworkPlan, $($c[0]): stops with 2 and names $($c[3])" {
            $p = Plan-Local $c[1] $c[2]; (Find-At $p 'stop 2 ') -eq 0 -and $p.Contains($c[3]) -and -not $p.Contains('|')
        }
    }
    Try-Check 'the texts of 3a, 3b, 3c and 3e, as the plan gives them, fit in 80 columns' {
        $plans = @((Plan-Local @($wifi)), (Plan-Local @($internet)), (Plan-Local @()), (Plan-Local @($atHome) @{ TakenPorts = $httpd }),
            (Plan-Local @($atHome) @{ TakenPorts = @(@{ Port = 4222; Program = '' }) }), (Plan-Local @($atHome) @{ Admin = $false }))
        @($plans | Where-Object { (Find-At $_ 'stop 3 ') -ne 0 }).Count -eq 0 -and
        @($plans | ForEach-Object { "trellis install: $($_.Substring(7))" -split "`n" } | Where-Object { $_.Length -gt 80 }).Count -eq 0
    }
    Try-Check 'Get-LocalNetworkSteps with two ranges: both in the settings and in both rules' { (Show-Plan @(Get-LocalNetworkSteps @('192.168.1.0/24', '10.8.0.0/24'))) -ceq (Get-WantSteps '192.168.1.0/24,10.8.0.0/24') }
    Try-Check 'Get-LocalRemovalPlan: both rules and the certificate of this machine, by name' { (Show-Plan @(Get-LocalRemovalPlan 'NGOM_PC.lan')) -ceq 'rule Kheira pages|rule Kheira machines|certificate Kheira (ngom-pc)' }

    # What group a machine is in: core.toml first; when an uninstall that kept the state removed it, what is left in the state.
    $on = "[fleet]`nenabled = true`n"; $isLocal = "network = `"local`"`n"
    $pinLan = '{"realm_id":"r-test","overlord_node_key":"lan:00ff","overlord_host":"ngom-pc"}'; $pinTail = $pinLan.Replace('lan:', 'nodekey:')
    function Write-File([string]$Path, [string]$Text) { [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path)); [System.IO.File]::WriteAllText($Path, $Text) }
    $script:machineNo = 0
    function New-Name { $script:machineNo++; return "x$($script:machineNo)" }   # a short name for the folder of a test machine
    foreach ($c in @(   # name, core.toml, pin.json, a file in the state folder ('' = not there), the answer
            @('an empty machine', '', '', '', ''),
            @('[fleet] without a network key', $on, '', '', 'tailscale'),
            @('network = "tailscale"', "${on}network = `"tailscale`"`n", '', '', 'tailscale'),
            @('network = "local"', "$on$isLocal", '', '', 'local'),
            @('network = "local" with CRLF, spaces and a remark, between other tables',
                "[budget]`r`nmax = 3`r`n`r`n[fleet]`r`n  network=`"local`"   # mine`r`nenabled = true`r`n`r`n[pane]`r`nenabled = false`r`n", '', '', 'local'),
            @('network = "local" only in a remark and in another table', "$on# $isLocal`n[other]`n$isLocal", '', '', 'tailscale'),
            @('[fleet] with enabled = false', "[fleet]`nenabled = false`n", '', '', ''),
            @('a core.toml without [fleet]', "[budget]`nmax = 3`n", '', '', ''),
            @('core.toml gone, lan/link.key left', '', '', 'lan/link.key', 'local'),
            @('core.toml gone, the pin of a local group left', '', $pinLan, '', 'local'),
            @('core.toml gone, the pin of a Tailscale group left', '', $pinTail, '', 'tailscale'),
            @('core.toml gone, the folder tailnet left', '', '', 'tailnet/state.json', 'tailscale'),
            @('core.toml says Tailscale, lan/link.key is there', $on, '', 'lan/link.key', 'tailscale'),
            @('core.toml says local, the folder tailnet is there', "$on$isLocal", '', 'tailnet/state.json', 'local'))) {
        Try-Check "Get-GroupKind, $($c[0]): '$($c[4])'" {
            Use-Machine (New-Name)
            if ($c[1]) { Write-File $ConfigFile $c[1] }
            if ($c[2]) { Write-File $PinFile $c[2] }
            if ($c[3]) { Write-File (In-Data (@('core') + $c[3].Split('/'))) 'x' }
            [string](Get-GroupKind) -ceq $c[4]
        }
    }

    # The join line of a local group.
    function New-LocalArg([hashtable]$More = @{}) {
        $over = @{ net = 'local'; authkey = ''; overlord_addr = '192.168.1.20'; overlord_host = 'ngom-pc'; overlord_node_key = 'lan:00ff'; get_url = 'http://192.168.1.20:4443/get' }
        foreach ($k in $More.Keys) { $over[$k] = $More[$k] }
        return New-JoinArg $over
    }
    Try-Check 'join line with net local and no authkey is read' {
        $j = ConvertFrom-TrellisJoinArg (New-LocalArg)
        $j.net -ceq 'local' -and $j.overlord_addr -ceq '192.168.1.20' -and $j.authkey -ceq '' -and $j.overlord_host -ceq 'ngom-pc' -and $j.overlord_node_key -ceq 'lan:00ff'
    }
    Try-Check 'join line with net local and an IPv6 address: the address in overlord_addr, in brackets in get_url, as the core writes them' {
        $j = ConvertFrom-TrellisJoinArg (New-LocalArg @{ overlord_addr = 'fd00::14'; get_url = 'http://[fd00::14]:4443/get' })
        $j.overlord_addr -ceq 'fd00::14' -and $j.get_url -ceq 'http://[fd00::14]:4443/get'
    }
    foreach ($c in @(@('a local group', { New-LocalArg @{ get_url = 'http://[fd00::14/get' } }), @('a Tailscale group', { New-JoinArg @{ get_url = 'http://[fd00::14]:4443/get' } }))) {
        Try-Check "join line of $($c[0]) with a bad get_url is refused with 2" { (Error-Of { ConvertFrom-TrellisJoinArg (& $c[1]) }) -ceq 'E2: join argument: bad get_url' }
    }
    foreach ($a in '', 'ngom-pc', '192.168.1', '192.168.1.999', '192.168.1.20:4443', '192.168.1.20/24', "192.168.1.20`",`"x`":`"") {
        Try-Check "join line with net local and overlord_addr '$a' is refused with 2" { (Error-Of { ConvertFrom-TrellisJoinArg (New-LocalArg @{ overlord_addr = $a }) }) -match '^E2: .*overlord_addr' }
    }
    Try-Check 'join line with net x is refused with 2' { (Error-Of { ConvertFrom-TrellisJoinArg (New-LocalArg @{ net = 'x' }) }) -ceq 'E2: join argument: bad net' }
    foreach ($c in @(@('without net', @{ authkey = '' }), @('with an empty net', @{ authkey = ''; net = '' }))) {
        Try-Check "GUARD: join line $($c[0]): an empty authkey stays refused with 2" { (Error-Of { ConvertFrom-TrellisJoinArg (New-JoinArg $c[1]) }) -ceq 'E2: join argument: bad authkey' }
    }

    # The three functions that ask the real machine; they change nothing.
    Try-Check 'Get-PortUser: a port that is really listened on is taken, and free again after the listener stopped' {
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0); $listener.Start()
        try { $port = $listener.LocalEndpoint.Port; $user = Get-PortUser $port } finally { $listener.Stop() }
        $free = Get-PortUser $port
        $null -ne $user -and $user.Port -eq $port -and (-not $onWindows -or $user.Program -eq (Split-Path -Leaf (Get-Process -Id $PID).Path)) -and $null -eq $free
    }
    Try-Check 'Get-LocalNetworkFacts: every address of this machine comes with its length, adapter, network and category' {
        if (-not $onWindows) { return $null -ne (Get-Command Get-LocalNetworkFacts) }
        $facts = Get-LocalNetworkFacts
        $odd = @($facts.Addresses | Where-Object {
                $row = $_; $ip = $null
                -not [System.Net.IPAddress]::TryParse([string]$row.Address, [ref]$ip) -or $row.Prefix -lt 0 -or $row.Prefix -gt 32 -or
                @('Adapter', 'Network', 'Category' | Where-Object { -not $row.ContainsKey($_) }).Count -gt 0 -or
                [string]$row.Category -cnotin 'Public', 'Private', 'DomainAuthenticated', ''
            })
        $facts.ContainsKey('Addresses') -and $facts.ContainsKey('TakenPorts') -and $odd.Count -eq 0
    }
    Try-Check 'Open-RootStore for reading: the trusted roots of this machine on Windows, nothing on another system' {
        $store = Open-RootStore 'ReadOnly'
        if (-not $onWindows) { return $null -eq $store }
        try { "$($store.Location) $($store.Name)" -eq 'LocalMachine Root' -and @($store.Certificates).Count -gt 0 } finally { $store.Close() }
    }

    # The whole Install-Trellis for a main machine, on the fake machine of 2e. -From is copied into the get folder of the temp folder.
    $mainFrom = New-AgentBundle 'main-from'; $ourName = 'CN=Kheira (ngom-pc)'
    function Use-Main([string]$Name, [string]$Network = '', [string[]]$Answers = @()) {
        Use-Machine $Name; $script:Overlord = $true; $script:From = $mainFrom.Dir; $script:Network = $Network
        if ($Answers.Count -gt 0) { $fk.CanAsk = $true; $fk.Answers = $Answers }
        Use-ReadyAgent
    }
    function Use-Local([string]$Name, [string]$Network = 'local', [string[]]$Answers = @()) {
        Use-Main $Name $Network $Answers; $fk.CaText = To-Pem (Get-TestCert $ourName)
    }
    function To-Toml([string]$Text) { return $Text.Replace('\', '\\') }
    function Get-TailscaleToml { return "[fleet]`nenabled = true`nauthkey_file = `"$(To-Toml (Join-Path $Fleetd 'authkey'))`"`nget_dir = `"$(To-Toml (In-Data 'get'))`"`n" }
    function Get-LocalToml([string]$From = '192.168.1.0/24') { return "[fleet]`nenabled = true`nnetwork = `"local`"`nlocal_subnets = [`"$From`"]`nget_dir = `"$(To-Toml (In-Data 'get'))`"`n" }
    function Get-Asked { return $fk.Asked -join '|' }
    function Test-NoNetworkCall { return @($fk.Calls -match '^(get|add|remove)-rule|^store-').Count -eq 0 }
    function Test-NoAuthKey { return -not (Test-Path -LiteralPath (Join-Path $Fleetd 'authkey')) }
    function Get-Firewall {
        return @($fk.Rules | ForEach-Object {
            "$($_.DisplayName): $($_.Direction) $($_.Action) $($_.Protocol) $(@($_.LocalPort) -join ',') $(@($_.Profile) -join ',') from $(@($_.RemoteAddress) -join ',')"
        } | Sort-Object) -join '|'
    }
    function Get-WantFirewall([string]$From) { return "Kheira machines: Inbound Allow TCP 4222 Private,Domain from $From|Kheira pages: Inbound Allow TCP 4443 Private,Domain from $From" }
    function Get-GroupOrder {
        $calls = @($fk.Calls -match '^(stop-service|protect|add-rule|start-|store-add|trellisd setup)')
        return @($calls | ForEach-Object { $_ -replace '^(protect|trellisd setup) .*', '$1' }) -join ','
    }
    $mainOrder = "protect,add-rule Kheira pages,add-rule Kheira machines,start-service TrellisBoot,start-task TrellisAux,store-add $ourName,trellisd setup"
    $linkLine = 'trellis install: overlord installed; open the link above to finish setup'

    # A Tailscale main machine is made as before the local network was there. These checks are green on that older installer too.
    function Test-TailscaleMain([string]$Toml) {
        return $script:code -eq 0 -and (Read-Text $ConfigFile) -ceq $Toml -and (Test-NoNetworkCall) -and $fk.FactsRead -eq 0 -and -not (Test-Path -LiteralPath $PinFile) -and
            (Test-End $script:out "`n$($fk.Setup)`n$linkLine") -and $script:out -notmatch 'firewall|certificate'
    }
    $ran = @{}   # what each of these runs printed and asked, for the checks of 1a and 1c
    function Save-Run([string]$Name) { $ran[$Name] = @{ Out = $script:out; Asked = Get-Asked } }
    foreach ($c in @(@('with -Network tailscale', 't-switch', 'tailscale', @()), @('with nobody to ask', 't-nobody', '', @()), @('and a person who presses Enter', 't-enter', '', @('')))) {
        Try-Check "GUARD: a new Tailscale main machine $($c[0]): core.toml as today, no network key, no firewall rule, no certificate, no key file, the same order" {
            Use-Main $c[1] $c[2] $c[3]; Run-Upgrade; Save-Run $c[1]
            (Test-TailscaleMain (Get-TailscaleToml)) -and (Read-Text $ConfigFile) -notmatch '(?m)^\s*(network|local_subnets)\b' -and (Test-NoAuthKey) -and
            (Get-Order) -ceq "register-service,ctl stage,register-task,$started"
        }
    }
    Try-Check 'GUARD: a new Tailscale main machine with -AuthKeyFile gets the key file' {
        Use-Main 't-key' 'tailscale'; $script:AuthKeyFile = Join-Path $tmp 'main.key'; [System.IO.File]::WriteAllText($AuthKeyFile, "tskey-auth-kX`n"); Run-Upgrade
        (Test-TailscaleMain (Get-TailscaleToml)) -and (Read-Text (Join-Path $Fleetd 'authkey')) -ceq "tskey-auth-kX`n"
    }
    foreach ($n in '', 'Tailscale') {
        Try-Check "GUARD: the upgrade of a Tailscale main machine with -Network '$n' asks nothing and keeps the keys and tables of the owner" {
            Use-Main "t-up$n" $n; $fk.CanAsk = $true; $fk.Service = 'Running'; $fk.Tasks['TrellisAux'] = 'Running'
            $own = "$(Get-TailscaleToml)hostname = `"ryzen`"`nowner_login = `"o@x`"`n"; Write-File $ConfigFile "$own`n[budget]`nmax = 3`n"
            Run-Upgrade; Save-Run "t-up$n"
            (Test-TailscaleMain "[budget]`nmax = 3`n`n$own") -and (Get-Asked) -ceq ''
        }
    }
    Try-Check 'GUARD: a Tailscale main machine after an uninstall that kept the state (no core.toml): asked nothing, core.toml as today' {
        Use-Main 't-back'; $fk.CanAsk = $true; Write-File (In-Data 'core', 'tailnet', 'state.json') 'x'; Run-Upgrade; Save-Run 't-back'
        (Test-TailscaleMain (Get-TailscaleToml)) -and (Get-Asked) -ceq ''
    }
    Try-Check 'a new main machine with nobody to ask and no -Network says so after the checksums, in the words of 1c' {
        $o = $ran['t-nobody'].Out; (Find-At $o "`n$say1c`n") -gt (Find-At $o 'checksums ok') -and (Count-Of $o 'nobody to ask') -eq 1 -and $ran['t-nobody'].Asked -ceq ''
    }
    Try-Check 'GUARD: the words of 1c come only then: not with a switch, a person, an upgrade or a kept state' {
        $others = @($ran.Keys | Where-Object { $_ -ne 't-nobody' }); $others.Count -eq 5 -and @($others | Where-Object { $ran[$_].Out.Contains('nobody to ask') }).Count -eq 0
    }

    # The questions of screen 1a. $fk.Answers holds what the person types; a question more than that is an error.
    Try-Check 'a person is asked once, after the checksums, in the words of 1a; Enter is Tailscale' {
        $o = $ran['t-enter'].Out; $ran['t-enter'].Asked -ceq $askKind -and (Find-At $o "`n$say1a`n") -gt (Find-At $o 'checksums ok')
    }
    Try-Check 'the answer 1 is Tailscale' { Use-Main 'q-1' '' '1'; Run-Upgrade -Group; (Test-TailscaleMain (Get-TailscaleToml)) -and (Get-Asked) -ceq $askKind }
    Try-Check 'the answer 2 is the local network, and the address in use is named (1b)' {
        Use-Local 'q-2' '' '2'; Run-Upgrade -Group
        $script:code -eq 0 -and (Get-Asked) -ceq $askKind -and (Read-Text $ConfigFile) -ceq (Get-LocalToml) -and (Find-At $script:out "`n$say1b`n") -gt (Find-At $script:out $askKind)
    }
    Try-Check 'a wrong answer asks again, as often as it takes' {
        Use-Local 'q-wrong' '' 'x', '3', '0', 'local', '2'; Run-Upgrade -Group
        $script:code -eq 0 -and (Get-Asked) -ceq (@($askKind) * 5 -join '|') -and (Read-Text $ConfigFile) -ceq (Get-LocalToml)
    }
    $twoFacts = @{ Addresses = @($atHome, $internet, $vpn); TakenPorts = @() }
    foreach ($c in @(@('2', '10.8.0.0/24'), @('', '192.168.1.0/24'))) {
        Try-Check "two addresses: the second question has the words of 1a, the answer '$($c[0])' uses $($c[1]), and 1b is not printed" {
            Use-Local "q-two$($c[0])" '' '2', $c[0]; $fk.Facts = $twoFacts; Run-Upgrade -Group
            $script:code -eq 0 -and (Get-Asked) -ceq "$askKind|$askAddress" -and $script:out.Contains("`n$say1aAddress`n") -and -not $script:out.Contains('trellis install: using ') -and
            (Read-Text $ConfigFile) -ceq (Get-LocalToml $c[1]) -and (Get-Firewall) -ceq (Get-WantFirewall $c[1])
        }
    }
    Try-Check 'two addresses with -Network local: only the address is asked; 0, 3, -1 and a word ask again' {
        Use-Local 'q-address' 'local' '0', '3', '-1', 'Ethernet', '1'; $fk.Facts = $twoFacts; Run-Upgrade -Group
        $script:code -eq 0 -and (Get-Asked) -ceq (@($askAddress) * 5 -join '|') -and (Read-Text $ConfigFile) -ceq (Get-LocalToml)
    }

    # A new main machine on a local network. A core that is in no group runs already, so that there is something to stop.
    Try-Check 'MAIN: a new main machine with -Network local ends with 0; core.toml, whole, has the network and no key file' {
        Use-Local 'l-main'; $fk.Service = 'Running'; Run-Upgrade -Group
        $script:code -eq 0 -and (Read-Text $ConfigFile) -ceq (Get-LocalToml) -and (Get-GroupKind) -ceq 'local' -and (Test-NoAuthKey) -and -not (Test-Path -LiteralPath $PinFile) -and (Get-Asked) -ceq ''
    }
    Try-Check 'local main machine: two rules, TCP 4443 and 4222, private and domain networks, only from the network of the address, each with a description' {
        (Get-Firewall) -ceq (Get-WantFirewall '192.168.1.0/24') -and @($fk.Rules | Where-Object { -not $_.Description }).Count -eq 0
    }
    Try-Check 'local main machine: stop, rights, rules, service, agent part, certificate, setup, in this order' { (Get-GroupOrder) -ceq "stop-service TrellisBoot,$mainOrder" }
    Try-Check 'local main machine: the three lines of 2a, then what trellisd setup prints, and nothing after it' {
        (Test-End $script:out "`n$say2a`n$($fk.Setup)") -and -not $script:out.Contains('overlord installed') -and $script:out.Contains("`n$say1b`n") -and -not $script:out.Contains('nobody to ask')
    }
    Try-Check 'local main machine: the certificate the core made is in the trusted roots, and the store is closed again' {
        @($fk.Certs).Count -eq 1 -and $fk.Certs[0].Thumbprint -ceq (Get-TestCert $ourName).Thumbprint -and $fk.StoresOpen -eq 0
    }
    Try-Check '-Network in capitals with -Address: that address is used and named (1b), nothing is asked' {
        Use-Local 'l-address' 'LOCAL'; $fk.CanAsk = $true; $fk.Facts = $twoFacts; $script:Address = '10.8.0.3'; Run-Upgrade -Group
        $script:code -eq 0 -and (Get-Asked) -ceq '' -and (Read-Text $ConfigFile) -ceq (Get-LocalToml '10.8.0.0/24') -and (Get-Firewall) -ceq (Get-WantFirewall '10.8.0.0/24') -and
        $script:out.Contains("`ntrellis install: using 10.8.0.3 (OpenVPN TAP), network 10.8.0.0/24`n")
    }
    foreach ($s in 'CN=Kheira (other-pc)', "$ourName, O=somebody") {
        Try-Check "a certificate with the name $s is not trusted: one warning, and the install ends with 0" {
            Use-Local "l-cert$($s.Length)"; $fk.CaText = To-Pem (Get-TestCert $s); Run-Upgrade -Group
            $script:code -eq 0 -and @($fk.Calls -like 'store-add*').Count -eq 0 -and @($fk.Certs).Count -eq 0 -and $fk.StoresOpen -eq 0 -and
            @($script:out -split "`n" | Where-Object { $_.StartsWith('trellis install: WARNING:') }).Count -eq 1 -and -not $script:out.Contains($trusts) -and (Test-End $script:out "`n$($fk.Setup)")
        }
    }
    Try-Check 'no certificate file from the core: 7, nothing goes into the trusted roots and setup is not run' {
        Use-Local 'l-nocert'; $fk.CaText = ''; Run-Upgrade -Group
        $script:code -eq -1 -and $script:err -match '^E7: ' -and @($fk.Calls -like 'store-add*').Count -eq 0 -and @($fk.Calls -like 'trellisd setup*').Count -eq 0 -and $fk.Service -ceq 'Running'
    }

    # What stops the installer: before the first call to the machine, and every file and folder is as before.
    function Get-Tree {   # .NET with the \\?\ form, because of the folder aux
        $all = [System.IO.Directory]::GetFileSystemEntries((Get-LongPath $DataDir), '*', [System.IO.SearchOption]::AllDirectories)
        return @($all | Sort-Object | ForEach-Object { if ([System.IO.File]::Exists($_)) { "$_ $(Get-TrellisSha256 $_)" } else { $_ } }) -join "`n"
    }
    function Run-Stopped { $script:tree = Get-Tree; Run-Upgrade -Group }
    function Test-Untouched { return $script:code -eq -1 -and $fk.Calls.Count -eq 0 -and (Get-Tree) -ceq $script:tree }
    function Test-BeforeFiles { return -not $script:out.Contains('checksums ok') }
    $askedLocal = @{ CanAsk = $true; Answers = @('2') }; $askedFirst = @{ CanAsk = $true; Answers = @('1') }
    foreach ($c in @(   # name, -Network, what the machine is, the whole error, must it come before the files are read
            @('3a, a Public network', 'local', @{ Facts = @{ Addresses = @($wifi); TakenPorts = @() } }, "E3: $say3a", $false),
            @('3a after the question', '', ($askedLocal + @{ Facts = @{ Addresses = @($wifi); TakenPorts = @() } }), "E3: $say3a", $false),
            @('3a after the second question', 'local', ($askedFirst + @{ Facts = @{ Addresses = @($wifi, $vpn); TakenPorts = @() } }), "E3: $say3a", $false),
            @('3b, no private address', 'local', @{ Facts = @{ Addresses = @($internet); TakenPorts = @() } }, "E3: $(Get-Say3b 'found only 203.0.113.7')", $false),
            @('3b, no address at all, after the question', '', ($askedLocal + @{ Facts = @{ Addresses = @(); TakenPorts = @() } }), "E3: $(Get-Say3b 'found none')", $false),
            @('3c, a port in use', 'local', @{ Facts = @{ Addresses = @($atHome); TakenPorts = $httpd } }, "E3: $(Get-Say3c 4443 'httpd.exe')", $false),
            @('3c after the second question', 'local', ($askedFirst + @{ Facts = @{ Addresses = @($atHome, $vpn); TakenPorts = $httpd } }), "E3: $(Get-Say3c 4443 'httpd.exe')", $false),
            @('3e, no Administrator', 'local', @{ Admin = $false }, "E3: $say3e", $true),
            @('3e after the question', '', ($askedLocal + @{ Admin = $false }), "E3: $say3e", $false))) {
        Try-Check "stop $($c[0]): the whole text, before anything is stopped or changed" {
            Use-Local (New-Name) $c[1]; $fk.Service = 'Running'; foreach ($k in $c[2].Keys) { $fk[$k] = $c[2][$k] }
            Run-Stopped; $script:err -ceq $c[3] -and (Test-Untouched) -and (-not $c[4] -or (Test-BeforeFiles))
        }
    }
    Try-Check 'stop 3e in the window of an ordinary user, where the installer would install for that user' {
        Use-Local 's-user'; $script:Mode = 'user'; $fk.Admin = $false; Run-Stopped; $script:err -ceq "E3: $say3e" -and (Test-Untouched) -and (Test-BeforeFiles)
    }
    Try-Check 'stop: two addresses, nobody to ask and no -Address: 2, and -Address is named' {
        Use-Local 's-two'; $fk.Facts = $twoFacts; Run-Stopped; $script:err -match '^E2: ' -and $script:err.Contains('-Address') -and (Test-Untouched)
    }
    # A main machine that is in a group. In the local one the owner wrote two ranges and keys of his own.
    $ranges = 'local_subnets = [ "192.168.1.0/24","10.8.0.0/24" ]   # home and the VPN'
    function Set-Group([string]$Kind) {
        $toml = if ($Kind -eq 'local') {
            "[budget]`nmax = 3`n`n[fleet]`nenabled = true`nnetwork = `"local`"`n$ranges`nhostname = `"ryzen`"`nheartbeat_s = 7`nget_dir = `"$(To-Toml (In-Data 'get'))`"`n`n[pane]`nreplay_days = 9`n"
        } else { "$(Get-TailscaleToml)hostname = `"ryzen`"`n" }
        Write-File $ConfigFile $toml; $fk.Service = 'Running'; $fk.Tasks['TrellisAux'] = 'Running'
    }
    foreach ($c in @(   # name, the group it is in or the folder that an uninstall left in the state, -Network, the whole text
            @('-Network local on a Tailscale main machine', 'tailscale', '', 'local', $say3dLocal),
            @('-Network tailscale on a local main machine', 'local', '', 'tailscale', $say3dTailscale),
            @('-Network local after an uninstall that kept a Tailscale group', '', 'tailnet', 'local', $say3dLocal),
            @('-Network tailscale after an uninstall that kept a local group', '', 'lan', 'tailscale', $say3dTailscale))) {
        Try-Check "stop 3d, $($c[0]): the whole text with 2, before the files are read and before anything is changed" {
            Use-Local (New-Name) $c[3]; $fk.CanAsk = $true
            if ($c[1]) { Set-Group $c[1] } else { Write-File (In-Data 'core', $c[2], 'link.key') 'x' }
            Run-Stopped; $script:err -ceq "E2: $($c[4])" -and (Test-Untouched) -and (Test-BeforeFiles) -and (Get-Asked) -ceq ''
        }
    }
    Try-Check 'stop 3d, -Network local with the upgrade of a minion of a Tailscale group' {
        Use-Minion 's-minion'; $script:Network = 'local'; Run-Stopped; $script:err -ceq "E2: $say3dLocal" -and (Test-Untouched) -and (Test-BeforeFiles)
    }
    Try-Check 'stop 3e: the upgrade of a local main machine without an Administrator' {
        Use-Local 's-upgrade' ''; Set-Group 'local'; $fk.Admin = $false; Run-Stopped; $script:err -ceq "E3: $say3e" -and (Test-Untouched) -and (Test-BeforeFiles)
    }
    $keyFile = Join-Path $tmp 'some.key'; [System.IO.File]::WriteAllText($keyFile, 'tskey-auth-kX')
    function Use-Join([string]$Name, [hashtable]$Over) {
        Use-Main $Name; $script:Overlord = $false
        $Over.sums_sha256 = Get-TrellisSha256 (Join-Path $mainFrom.Dir 'SHA256SUMS')
        $script:JoinArg = if ($Over.net -eq 'local') { New-LocalArg $Over } else { New-JoinArg $Over }
    }
    foreach ($c in @(   # name, what is set up, what the text names, $true: only known when nobody could be asked, so after the files are read
            @('-Address for a Tailscale main machine', { Use-Main 'b-address' 'tailscale'; $script:Address = '192.168.1.20' }, '-Address'),
            @('-Address with nobody to ask and no -Network', { Use-Main 'b-nobody'; $script:Address = '192.168.1.20' }, '-Address', $true),
            @('-Address for a local main machine that is in its group', { Use-Local 'b-in' ''; Set-Group 'local'; $script:Address = '192.168.1.20' }, '-Address'),
            @('-Address with a join line', { Use-Join 'b-join' @{ net = 'local' }; $script:Address = '192.168.1.20' }, '-Address'),
            @('-Address with the upgrade of a minion', { Use-Minion 'b-minion'; $script:Address = '192.168.1.20' }, '-Address'),
            @('-Network with a join line', { Use-Join 'b-network' @{ net = 'local' }; $script:Network = 'local' }, '-Network'),
            @('-AuthKeyFile with -Network local', { Use-Local 'b-key'; $script:AuthKeyFile = $keyFile }, '-AuthKeyFile'),
            @('-AuthKeyFile for a local main machine that is in its group', { Use-Local 'b-key-in' ''; Set-Group 'local'; $script:AuthKeyFile = $keyFile }, '-AuthKeyFile'),
            @('-Network foo', { Use-Main 'b-foo' 'foo' }, '-Network'),
            @('a local join line on a machine of a Tailscale group', { Use-Join 'b-to-local' @{ net = 'local' }; Write-File $ConfigFile $on; Write-File $PinFile $pinTail }, 'Nothing was changed'),
            @('a Tailscale join line on a machine of a local group', { Use-Join 'b-to-tail' @{}; Write-File $ConfigFile "$on$isLocal"; Write-File $PinFile $pinLan }, 'Nothing was changed'))) {
        Try-Check "$($c[0]) is refused with 2; the text says '$($c[2])'; $(if (-not $c[3]) { 'before the files are read and ' })before anything is changed" {
            & $c[1]; Run-Stopped; $script:err -match '^E2: ' -and $script:err.Contains($c[2]) -and (Test-Untouched) -and ($c[3] -or (Test-BeforeFiles))
        }
    }

    # The upgrade of a local main machine. Its own core holds the two ports, and the network may be called Public by now: neither is looked at.
    function New-OldRule([string]$Name) {
        return [pscustomobject]@{ Name = [guid]::NewGuid().ToString(); DisplayName = $Name; Description = 'old'; Direction = 'Inbound'; Action = 'Allow'; Protocol = 'TCP'; LocalPort = '1'; Profile = 'Any'; RemoteAddress = 'Any' }
    }
    function Get-Settings([string]$Text) {   # the lines in one order; of the ranges only the values
        return @($Text -split "`n" | Where-Object { $_ -ne '' } | ForEach-Object { if ($_ -match '^local_subnets') { ($_ -replace '#.*', '') -replace '\s', '' } else { $_ } } | Sort-Object) -join "`n"
    }
    Try-Check 'upgrade of a local main machine: asks nothing, looks at no address or port; core.toml keeps both ranges and every other line' {
        Use-Local 'l-up' ''; Set-Group 'local'; $fk.CanAsk = $true; $fk.Facts = @{ Addresses = @($wifi); TakenPorts = $httpd }; $was = Read-Text $ConfigFile
        $fk.Rules = @('Kheira pages', 'Kheira machines', 'Kheira machines', 'Kheira pages of a friend' | ForEach-Object { New-OldRule $_ })
        Run-Upgrade -Group; $now = Read-Text $ConfigFile
        $script:code -eq 0 -and (Get-Asked) -ceq '' -and $fk.FactsRead -eq 0 -and (Get-Settings $now) -ceq (Get-Settings $was) -and (Get-GroupKind) -ceq 'local' -and (Test-NoAuthKey)
    }
    Try-Check 'upgrade of a local main machine: the old rules of these two names are replaced, with both ranges; another rule stays' {
        $want = @((Get-WantFirewall '192.168.1.0/24,10.8.0.0/24').Split('|')) + 'Kheira pages of a friend: Inbound Allow TCP 1 Any from Any'; $calls = @($fk.Calls)
        (Get-Firewall) -ceq (@($want | Sort-Object) -join '|') -and @('Kheira pages', 'Kheira machines' | Where-Object {
                $last = [array]::LastIndexOf($calls, "remove-rule $_"); $last -lt 0 -or $last -gt [array]::IndexOf($calls, "add-rule $_") }).Count -eq 0
    }
    Try-Check 'upgrade of a local main machine: the same order, the certificate again, and the same lines at the end' {
        (Get-GroupOrder) -ceq "stop-service TrellisBoot,$mainOrder" -and @($fk.Certs | Where-Object { $_.Subject -ceq $ourName }).Count -eq 1 -and $fk.StoresOpen -eq 0 -and
        $script:out -match '(?m)^trellis install: firewall: 2 rules added, private networks only$' -and $script:out -match 'from 192\.168\.1\.0/24.*10\.8\.0\.0/24\)' -and
        (Test-End $script:out "`n$say2aRest`n$($fk.Setup)") -and -not $script:out.Contains('nobody to ask') -and -not $script:out.Contains('trellis install: using ')
    }
    Try-Check 'upgrade of a local main machine with -Network local: like any other, and the line with the ranges stays as the owner wrote it' {
        Use-Local 'l-up-same' 'local'; Set-Group 'local'; Run-Upgrade -Group; $script:code -eq 0 -and (Read-Text $ConfigFile).Contains("`n$ranges`n") -and $fk.FactsRead -eq 0
    }
    foreach ($c in @(@('one address: nothing is asked', @($atHome), @(), ''), @('two addresses: only the address is asked', @($atHome, $vpn), @('1'), $askAddress))) {
        Try-Check "a local main machine after an uninstall that kept the state (no core.toml), $($c[0]); the range comes from the address" {
            Use-Local (New-Name) '' $c[2]; $fk.CanAsk = $true; $fk.Facts = @{ Addresses = $c[1]; TakenPorts = @() }; Write-File (In-Data 'core', 'lan', 'link.key') 'x'
            Run-Upgrade -Group; $script:code -eq 0 -and (Get-Asked) -ceq $c[3] -and (Read-Text $ConfigFile) -ceq (Get-LocalToml) -and (Get-Firewall) -ceq (Get-WantFirewall '192.168.1.0/24')
        }
    }

    # The whole install of a minion with a join line.
    function Get-MinionPin([string]$Rest) { return '{"realm_id":"r-test","realm_pub":"' + ('ab' * 32) + '","epoch":3,' + $Rest + "}`n" }
    $minionToml = "$on$isLocal"; $localPin = Get-MinionPin '"overlord_node_key":"lan:00ff","overlord_host":"ngom-pc","overlord_addr":"192.168.1.20"'
    Try-Check 'GUARD: a join line of a Tailscale group: core.toml, pin.json, the key file and the last lines are as today' {
        Use-Join 'j-tail' @{}; Run-Upgrade
        $script:code -eq 0 -and (Read-Text $ConfigFile) -ceq "${on}authkey_file = `"$(To-Toml (Join-Path $Fleetd 'authkey'))`"`n" -and
        (Read-Text $PinFile) -ceq (Get-MinionPin '"overlord_node_key":"nodekey:00ff","overlord_host":"trellis-overlord-o"') -and (Read-Text (Join-Path $Fleetd 'authkey')) -ceq "tskey-auth-kSECRET-ABC`n" -and
        (Read-Text (Join-Path $Fleetd 'invite')) -ceq "inv_SECRET-0123`n" -and (Test-NoNetworkCall) -and $fk.FactsRead -eq 0 -and
        (Test-End $script:out "`ntrellis install: installed; waiting up to 1s for the link to trellis-overlord-o`ntrellis install: joined realm r-test: link up, node n1")
    }
    Try-Check 'MAIN: a join line of a local group: core.toml and pin.json whole, the invite and no key file' {
        Use-Join 'j-local' @{ net = 'local' }; Run-Upgrade -Group
        $script:code -eq 0 -and (Read-Text $ConfigFile) -ceq $minionToml -and (Read-Text $PinFile) -ceq $localPin -and (Read-Text (Join-Path $Fleetd 'invite')) -ceq "inv_SECRET-0123`n" -and (Test-NoAuthKey)
    }
    Try-Check 'a join line of a local group: no firewall rule, no certificate, nothing asked, the realm is pinned, and the lines of 2d are the last' {
        (Test-NoNetworkCall) -and $fk.FactsRead -eq 0 -and (Get-Asked) -ceq '' -and @($fk.Calls -like 'trellisd realm pin *').Count -eq 1 -and (Test-End $script:out "`n$say2d")
    }
    foreach ($s in 'connecting', 'not-connected') {
        Try-Check "a join line of a local group with the link in the state ${s}: 7 and the words of 2e, whole" {
            Use-Join (New-Name) @{ net = 'local' }; $fk.Link = "{`"state`":`"$s`",`"network`":`"local`"}"; Run-Upgrade -Group; $script:code -eq -1 -and $script:err -ceq "E7: $say2e"
        }
    }
    foreach ($s in 'denied', 'revoked') {   # `trellisd realm status` gives no reason
        Try-Check "a join line of a local group with the link in the state ${s}: 7, the state is named and that a new install line is needed, not the words of 2e" {
            Use-Join (New-Name) @{ net = 'local' }; $fk.Link = "{`"state`":`"$s`",`"network`":`"local`"}"; Run-Upgrade -Group
            (Find-At $script:err "E7: the main machine ngom-pc (192.168.1.20) did not let this machine in ($s).") -eq 0 -and $script:err -match '(?s)install\s+line.*\bnew\b' -and
            $script:err -notmatch 'cannot reach|switched on|set-address'
        }
    }
    foreach ($c in @(@('says nothing', ''), @('is in a state that is not about the network', '{"state":"unpinned"}'))) {
        Try-Check "a join line of a local group and a core that $($c[0]): 7 with the old message" {
            Use-Join (New-Name) @{ net = 'local' }; $fk.Link = $c[1]; Run-Upgrade -Group; $script:err -match '^E7: the link is not up after 1s ' -and $script:err -notmatch 'cannot reach the main machine'
        }
    }
    foreach ($c in @(@('its settings stay', "${minionToml}hostname = `"mini`"`n"), @('after an uninstall that kept the state it gets its network back', ''))) {
        Try-Check "the upgrade of a minion of a local group, $($c[0]): no key file, no rule, the pin as it was, the lines of 2d" {
            Use-Join (New-Name) @{ net = 'local' }; $script:JoinArg = ''; Write-File $PinFile $localPin; if ($c[1]) { Write-File $ConfigFile $c[1] }
            Run-Upgrade -Group; $want = if ($c[1]) { $c[1] } else { $minionToml }
            $script:code -eq 0 -and (Read-Text $ConfigFile) -ceq $want -and (Read-Text $PinFile) -ceq $localPin -and (Test-NoAuthKey) -and (Test-NoNetworkCall) -and (Test-End $script:out "`n$say2d")
        }
    }
} finally {
    if (Get-Command Get-LongPath -ErrorAction SilentlyContinue) {   # Remove-Item at the end does not see a folder named aux
        foreach ($d in [System.IO.Directory]::GetDirectories($tmp)) {
            $d = Get-LongPath (Join-Path $d 'aux'); if ([System.IO.Directory]::Exists($d)) { [System.IO.Directory]::Delete($d, $true) }
        }
    }
    foreach ($v in $oldVars.Keys) { Set-Variable -Name $v -Value $oldVars[$v] }
}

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
    function Run-Exe([string[]]$A) {
        $ErrorActionPreference = 'Continue'   # 5.1: native stderr through 2>&1 must not throw
        # -NonInteractive: no question can wait for a person.
        $o = & $exe -NoProfile -NonInteractive @A 2>&1 | ForEach-Object { "$_" } | Out-String
        return @{ Code = $LASTEXITCODE; Out = $o }
    }
    function Run-Install($B, [string[]]$More) { return Run-Exe (@('-File', $install, '-From', $B.Dir, $B.Arg, '-WhatIf') + $More) }
    # A system run also asks this machine for a service, tasks, accounts and profiles, and Windows gives every new process the real
    # ProgramFiles. This wrapper sets the temp folders again and hides the machine's own, so a host with Trellis on it works too.
    # The same for firewall rules and trusted roots: -TRules names the rules that are there, -TCerts a folder of certificate files.
    $netMachine = @(
        '$fk = @{ Calls = New-Object System.Collections.ArrayList; HostName = "NGOM-PC"; StoresOpen = 0; Rules = @(); Certs = @() }'
        'if ($TRules) { $fk.Rules = @($TRules -split "," | ForEach-Object { [pscustomobject]@{ Name = [guid]::NewGuid().ToString(); DisplayName = $_ } }) }'
        'if ($TCerts) { $fk.Certs = @(Get-ChildItem -LiteralPath $TCerts -Filter *.crt | ForEach-Object { New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $_.FullName }) }'
        '. $TNet'
    ) -join "`n"
    $hermetic = Join-Path $tmp 'hermetic.ps1'
    [System.IO.File]::WriteAllText($hermetic, ((@(
        'param([Parameter(Position = 0)][string]$JoinArg, [string]$From, [string]$Mode, [string]$DesktopUser, [switch]$CoreOnly, [switch]$Check, [switch]$WhatIf,'
        '    [switch]$Overlord, [string]$Network, [string]$Address,'
        '    [string]$TInstall, [string]$TProgramFiles, [string]$TSystemDrive, [string]$TTask, [string]$TNet, [string]$TRules, [string]$TCerts)'
        '$env:ProgramFiles = $TProgramFiles; $env:SystemDrive = $TSystemDrive'
        'function Get-Service { }'
        'function Get-ScheduledTask([string]$TaskName) { if ($TTask -ne "" -and $TaskName -eq $TTask) { [pscustomobject]@{ TaskName = $TaskName; State = "Running" } } }'
        'function Get-LocalUser { }'
        'function Get-CimInstance { }'
        $netMachine
        '$pass = @{}; foreach ($k in $PSBoundParameters.Keys) { if ($k -cnotmatch "^T[A-Z]") { $pass[$k] = $PSBoundParameters[$k] } }'
        '& $TInstall @pass'
        'exit $LASTEXITCODE'
    ) -join "`n") + "`n"))
    function Run-Hermetic([string[]]$More) { return Run-Exe (@('-File', $hermetic, '-TInstall', $install, '-TProgramFiles', $pf, '-TSystemDrive', (Join-Path $tmp 'sysdrive'), '-TNet', $netFakes) + $More) }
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
        'param([string]$TInstall, [string]$TBundle, [string]$TArg, [string]$TVersion, [string]$TProgramFiles, [string]$TTask)'
        '$env:ProgramFiles = $TProgramFiles'
        '. $TInstall -Mode system -From $TBundle $TArg'
        'function Get-InstalledAgentVersion([string]$Trellisd) { return $TVersion }'
        'function Get-Service { }; function Get-CimInstance { }'
        'function Get-ScheduledTask([string]$TaskName) { if ($TTask -ne "" -and $TaskName -eq $TTask) { [pscustomobject]@{ TaskName = $TaskName; State = "Running" } } }'
        'try { $code = @(Install-Trellis)[-1]; exit ([int]$code) }'
        'catch {'
        '    $m = $_.Exception.Message'
        '    if ($m -match ''^E(\d+): (.*)'') { [Console]::Error.WriteLine($Matches[2]); exit ([int]$Matches[1]) }'
        '    [Console]::Error.WriteLine($m); exit 70'
        '}'
    ) -join "`n") + "`n"))
    function Run-Wrap([string]$Version, [string[]]$More = @('-TArg', $full.Arg), $B = $full) {
        return Run-Exe (@('-File', $wrap, '-TInstall', $install, '-TBundle', $B.Dir, '-TVersion', $Version, '-TProgramFiles', $pf, '-WhatIf') + $More)
    }
    $r = Run-Wrap '1.5.0'
    Check ($r.Code -eq 0 -and $r.Out -match 'What if' -and $r.Out -match 'agent part: already at 1\.5\.0' -and $r.Out -notmatch 'will be installed') "same installed version plans no staging ($($r.Code))"
    $r = Run-Wrap '1.6.0'
    Check ($r.Code -eq 6 -and $r.Out -match 'agent part' -and $r.Out -match 'older' -and $r.Out -match '1\.5\.0' -and $r.Out -match '1\.6\.0') "bundle older than the installed agent part is refused with 6 ($($r.Code))"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf, $la).Count -eq 0) 'agent part -WhatIf runs write nothing under ProgramData, Program Files or LOCALAPPDATA'

    # 3b. -From without a join line: refused on a machine that has not joined, an upgrade on one that has a pin.
    $r = Run-Hermetic @('-Mode', 'system', '-From', $full.Dir, '-WhatIf')
    Check ($r.Code -eq 2 -and $r.Out -match 'usage') "-From without a join line and without a pin exits 2 with the usage ($($r.Code))"
    $td = Join-Path $pd 'Trellis'; $p = [System.IO.Path]::Combine($td, 'core', 'fleetd', 'pin.json')
    [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $p)); [System.IO.File]::WriteAllText($p, '{"realm_id":"r-test","overlord_host":"ovl"}')
    function Run-Pinned([string[]]$More = @(), $B = $full) { return Run-Wrap '1.4.7' $More $B }
    $r = Run-Pinned
    Check ($r.Code -eq 0 -and $r.Out -match 'upgrade Trellis' -and $r.Out -notmatch 'pin the realm') "MAIN: with a pin it is an upgrade that does not pin again ($($r.Code))"
    $r = Run-Hermetic @('-Mode', 'system', '-CoreOnly', '-From', $full.Dir, '-WhatIf')
    Check ($r.Code -eq 0 -and $r.Out -match 'upgrade Trellis') "the same through install.ps1 itself with -CoreOnly ($($r.Code))"
    $badCore = New-AgentBundle 'agent-badcore'; [System.IO.File]::WriteAllText([System.IO.Path]::Combine($badCore.Dir, 'windows-amd64', 'trellisd.exe'), 'tampered')
    foreach ($c in @(@('trellisd.exe', $badCore), @('agent tar', $badTar))) {
        $r = Run-Pinned @() $c[1]
        Check ($r.Code -eq 5) "an upgrade from files with a wrong $($c[0]) is refused with 5 ($($r.Code))"
    }
    $known = To-Folders $shapes['v1.4.7'].Replace('USER=me', "USER=$kept") ([System.IO.Path]::Combine($pf, 'Trellis', 'bin')) $td
    function Get-PdHashes { return Get-Hashes @(Get-ChildItem -LiteralPath $pd -Recurse -File -Force | ForEach-Object { $_.FullName }) }
    foreach ($c in @(@('known', $known, 0, 'What if'), @('unknown', "$known`r`nwhoami`r`n", 6, 'nothing was changed'))) {
        [System.IO.File]::WriteAllText((Join-Path $td 'aux-run.cmd'), $c[1]); $was = Get-PdHashes
        $r = Run-Pinned @('-TTask', 'TrellisAux')
        Check ($r.Code -eq $c[2] -and $r.Out -match $c[3] -and (Get-PdHashes) -ceq $was) "an upgrade with -WhatIf and a starter that is $($c[0]) exits $($c[2]) and changes no file ($($r.Code))"
    }
    Remove-Item -LiteralPath $td -Recurse -Force

    # 3c. A main machine and its network, through the script itself; nobody can be asked.
    $mainB = New-AgentBundle 'agent-main'
    function To-Lf([string]$Text) { return $Text.Replace("`r`n", "`n") }
    if (Test-Admin) { Write-Host 'skip the refusal of -Network local without an Administrator (this test runs as Administrator)' }
    else {
        $r = Run-Exe @('-File', $install, '-Overlord', '-From', $mainB.Dir, '-Network', 'local', '-WhatIf')
        Check ($r.Code -eq 3 -and (To-Lf $r.Out).Contains("trellis install: $say3e") -and $r.Out -notmatch 'checksums ok|What if') "MAIN: -Overlord -Network local without an Administrator exits 3 with the words of 3e ($($r.Code))"
    }
    $r = Run-Exe @('-File', $install, '-Overlord', '-From', $mainB.Dir, '-Network', 'foo', '-WhatIf')
    Check ($r.Code -eq 2 -and $r.Out -match '-Network') "-Network foo exits 2 and names -Network ($($r.Code))"
    $r = Run-Hermetic @('-Overlord', '-From', $mainB.Dir, '-Mode', 'system', '-WhatIf')
    Check ($r.Code -eq 0 -and (To-Lf $r.Out).Contains("`n$say1c`n") -and $r.Out -match 'What if') "-Overlord with no -Network and nobody to ask exits 0 and says in the words of 1c that it uses Tailscale ($($r.Code))"
    $r = Run-Hermetic @('-Overlord', '-From', $mainB.Dir, '-Mode', 'system', '-Network', 'tailscale', '-WhatIf')
    Check ($r.Code -eq 0 -and $r.Out -match 'What if' -and $r.Out -notmatch 'nobody to ask') "-Overlord -Network tailscale exits 0 without the words of 1c ($($r.Code))"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf, $la).Count -eq 0) 'the main machine runs with -WhatIf write nothing under ProgramData, Program Files or LOCALAPPDATA'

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
    $bundleB = Join-Path $tmp 'get-browser'
    Copy-Item -LiteralPath $bundle -Destination $bundleB -Recurse
    $browser = Add-Browser $bundleB
    $bSumsSha = Get-TrellisSha256 (Join-Path $bundleB 'SHA256SUMS')

    $env:TRELLIS_BROWSER_SHA256 = ''; $env:TRELLIS_BROWSER_BIN_SHA256 = ''
    $r = Run-Exe @('-File', $install, '-From', $bundleB, (New-JoinArg @{ sums_sha256 = $bSumsSha }), '-CoreOnly', '-WhatIf')
    Check ($r.Code -eq 5) "browser zip with unpinned sha256 refused with 5 ($($r.Code))"

    $env:TRELLIS_BROWSER_SHA256 = $browser.Zip; $env:TRELLIS_BROWSER_BIN_SHA256 = $browser.Bin
    $r = Run-Exe @('-File', $install, '-From', $bundleB, (New-JoinArg @{ sums_sha256 = $bSumsSha }), '-CoreOnly', '-WhatIf')
    $outB = $r.Out
    Check ($r.Code -eq 0 -and $outB -match 'browser ok' -and $outB -match 'What if') "-WhatIf with valid browser zip exits 0 ($($r.Code))"
    Check (@(Get-ChildItem -Recurse -Force $pd, $pf, $la).Count -eq 0) 'browser -WhatIf writes nothing under ProgramData, Program Files or LOCALAPPDATA'

    $env:TRELLIS_BROWSER_SHA256 = $browser.Zip; $env:TRELLIS_BROWSER_BIN_SHA256 = ('3' * 64)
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
        'param([string]$TInstall, [string]$TRoot, [string]$TProgramFiles, [string]$TSystemDrive, [string]$TNet, [string]$TRules, [string]$TCerts)'
        '$env:ProgramFiles = $TProgramFiles; $env:SystemDrive = $TSystemDrive'
        '. $TInstall -Mode system -Uninstall'
        'foreach ($d in $DataDir, $TrellisPF, $Bin, $State) { if (-not $d.StartsWith($TRoot)) { exit 99 } }'
        'function Test-Admin { return $true }'
        'function Get-Process { }; function Stop-Process { }; function Get-Service { }; function Stop-Service { }; function Get-LocalUser { }; function Get-CimInstance { }'
        'function icacls.exe { }; function takeown.exe { }; function sc.exe { }; function Stop-ScheduledTask { }'
        '$script:hasTask = $true'
        'function Get-ScheduledTask([string]$TaskName) { if ($script:hasTask -and $TaskName -eq "TrellisAux") { [pscustomobject]@{ TaskName = $TaskName; State = "Running" } } }'
        'function Unregister-ScheduledTask([string]$TaskName) { Write-Host "unregistered $TaskName"; $script:hasTask = $false }'
        $netMachine
        'try { $code = [int]@(Uninstall-Trellis)[-1] } catch { [Console]::Error.WriteLine($_.Exception.Message); $code = 70 }'
        'foreach ($r in $fk.Rules) { Write-Host "still there: rule $($r.DisplayName)" }'
        'foreach ($c in $fk.Certs) { Write-Host "still there: $($c.Subject)" }'
        'if ($fk.StoresOpen -ne 0) { Write-Host "still open: $($fk.StoresOpen) stores" }'
        'exit $code'
    ) -join "`n") + "`n"))
    $starters += New-Left 'aux-run.cmd.bak-20261224-101010'
    $uia = Split-Path -Parent (New-Left 'uiatmp', 'x.tmp')
    $keep = @((New-Left 'core', 'ledger.db'), (New-Left 'auxconf', 'agents', 'overlord.toml'))
    $keys = New-Left 'config', 'owner-keys.json'; $null = New-Left 'config', 'core.toml'
    function Run-Uninstall([string[]]$More = @()) {
        return Run-Exe (@('-File', $unwrap, '-TInstall', $install, '-TRoot', $tmp, '-TProgramFiles', $pf, '-TSystemDrive', (Join-Path $tmp 'sysdrive'), '-TNet', $netFakes) + $More)
    }
    $r = Run-Uninstall
    Check ($r.Code -eq 0 -and $r.Out -match 'unregistered TrellisAux') "-Uninstall that keeps the state removes the task and leaves nothing to report ($($r.Code))"
    Check (@($starters + $uia | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0) '-Uninstall that keeps the state removes the starter files, their backups and uiatmp'
    Check (@($keep | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 2) '-Uninstall that keeps the state keeps the ledger and the agent settings'
    Check (-not (Test-Path -LiteralPath $keys) -and $r.Out -notmatch 'leftover config') '-Uninstall that keeps the state removes config\owner-keys.json and reports no leftover config'
    Remove-Item -LiteralPath $td -Recurse -Force
    $r = Run-SystemCheck 'TrellisAux'
    Check ($r.Code -eq 1 -and (Get-Leftovers $r.Out) -ceq 'leftover service: scheduled task TrellisAux') "-Check with a left task reports it and exits 1 ($($r.Code))"

    # 5c. What a local group leaves outside the folders: two firewall rules and the certificate in the trusted roots, all found by name.
    $lefts = 'leftover certificate: Kheira (ngom-pc)|leftover firewall rule: Kheira machines|leftover firewall rule: Kheira pages'
    $ownCert = Join-Path $tmp 'certs-own'; $allCerts = Join-Path $tmp 'certs-all'; $otherCerts = Join-Path $tmp 'certs-other'
    $strangers = 'CN=Kheira (other-pc)', 'CN=Kheira (ngom-pc), O=somebody', 'CN=Kheira (ngom-pc) 2', 'CN=Some Root'
    foreach ($d in $ownCert, $allCerts, $otherCerts) { [void][System.IO.Directory]::CreateDirectory($d) }
    Try-Check 'the certificate files for the checks below are made' {
        $our = 'CN=Kheira (ngom-pc)'; $files = @{ (Join-Path $ownCert '1.crt') = Get-TestCert $our; (Join-Path $allCerts '1.crt') = Get-TestCert $our; (Join-Path $allCerts '2.crt') = New-TestCert $our }
        for ($i = 0; $i -lt $strangers.Count; $i++) { foreach ($d in $allCerts, $otherCerts) { $files[(Join-Path $d "s$i.crt")] = Get-TestCert $strangers[$i] } }
        foreach ($f in $files.Keys) { [System.IO.File]::WriteAllText($f, (To-Pem $files[$f])) }
        $files.Count -eq 11
    }
    $r = Run-Hermetic @('-Mode', 'system', '-Check', '-TRules', 'Kheira pages,Kheira machines', '-TCerts', $ownCert)
    Check ($r.Code -eq 1 -and (Get-Leftovers $r.Out) -ceq $lefts) "-Check reports the two firewall rules and the certificate and exits 1 ($($r.Code))"
    $r = Run-Hermetic @('-Mode', 'system', '-Check', '-TRules', 'Kheira pages 2,Other', '-TCerts', $otherCerts)
    Check ($r.Code -eq 0 -and $r.Out -match 'nothing left') "GUARD: -Check says nothing about rules and certificates with other names ($($r.Code))"
    foreach ($c in @(@('and the state folder is there', $true), @('and the state folder is gone', $false))) {
        if ($c[1]) { $null = New-Left 'core', 'ledger.db' } else { Remove-Item -LiteralPath $td -Recurse -Force -ErrorAction SilentlyContinue }
        $r = Run-Uninstall @('-TRules', 'Kheira pages,Other,Kheira machines,Kheira machines,Kheira pages 2', '-TCerts', $allCerts)
        $still = @($r.Out -split "`r?`n" | Where-Object { $_ -match '^still ' } | Sort-Object) -join '|'
        $want = @(@('rule Other', 'rule Kheira pages 2') + $strangers | ForEach-Object { "still there: $_" } | Sort-Object) -join '|'
        Check ($r.Code -eq 0 -and $still -ceq $want -and $r.Out -notmatch 'leftover (firewall|certificate)') "-Uninstall removes every rule and certificate of a local group by name and no other one, $($c[0]) ($($r.Code))"
    }
    Remove-Item -LiteralPath $td -Recurse -Force -ErrorAction SilentlyContinue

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

    # 5d. -Check and the rights of the data folder, on real folders.
    if ($onWindows) {
        $openPd = New-ProgramData 'check'; $openData = Join-Path $openPd 'Trellis'
        [void][System.IO.Directory]::CreateDirectory((Join-Path $openData 'auxconf'))
        $env:ProgramData = $openPd; $dataWas = $DataDir
        try {
            $r = Run-SystemCheck
            $open = @($r.Out -split "`r?`n" | Where-Object { $_ -match '^open folder: ' })
            Check ($r.Code -eq 1 -and $open.Count -eq 1 -and $open[0].StartsWith("open folder: $openData ")) "MAIN: -Check names a data folder that ordinary users can write to and exits 1 ($($r.Code))"
            # After the step no ACE is open. This test cannot make the Administrators the owner, so once as it is (the owner is an
            # ordinary user, who can give himself the right again) and once with that owner trusted.
            $DataDir = $openData; Invoke-Rights { Protect-DataFolder $myName }
            $byOwner = @(Get-OpenFolders)
            $script:TrustedSids = @($trustedWas) + $mySid
            try { $closed = @(Get-OpenFolders) } finally { $script:TrustedSids = $trustedWas }
            Check ($script:err -eq '' -and $closed.Count -eq 0) "-Check after the step names no open folder ($($closed -join ', ') $script:err)"
            Check ($isAdmin -or ($byOwner -join '|') -ceq $openData) "-Check names a folder that an ordinary account owns ($($byOwner -join ', '))"
        } finally {
            $env:ProgramData = $pd; $DataDir = $dataWas
            & icacls.exe $openPd /grant "*${mySid}:(OI)(CI)F" /T /C /Q | Out-Null
        }
    }
} finally {
    $env:ProgramData = $oldPD; $env:ProgramFiles = $oldPF; $env:LOCALAPPDATA = $oldLA
    $env:TRELLIS_BROWSER_SHA256 = $oldBS; $env:TRELLIS_BROWSER_BIN_SHA256 = $oldBBS
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

if ($script:failed -gt 0) { Write-Host "$($script:failed) failed"; exit 1 }
Write-Host 'test-install.ps1: all passed'
exit 0
