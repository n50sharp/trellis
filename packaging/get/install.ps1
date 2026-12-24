<#
Trellis minion installer for Windows (Windows PowerShell 5.1 and pwsh 7). R33: installs for YOUR user by default, no
Administrator and no UAC prompt (-Mode user); -Mode system is today's install (service TrellisBoot as LocalSystem,
agent accounts: isolation) and needs an Administrator. T080, spec 007:
design decisions 4 (where the line comes from), 5 (join argument), 15 (packaging); scenario 2; story E24-S01;
docs/spec/03-architecture.md 6.1 (Minion join).
v1.5.0 the agent part: docs/v1.5.0/ax0-installed-folder-and-installer.md 4.5.

Usage:
  install.ps1 <join-arg>                  install for your user (no admin; from an Administrator prompt with no -Mode: the system install)
  install.ps1 -Mode system <join-arg>     the Administrator install (service TrellisBoot as LocalSystem, per-agent accounts)
  install.ps1 -From <dir> <join-arg>      same, from an offline bundle dir (SHA256SUMS and files); same checks
  install.ps1 -Uninstall [-Purge]         remove the TrellisBoot service, the agent part's task (and an old boot task), binaries, browser, agent users/homes; -Purge removes state
  install.ps1 -Check                      exit 0 when no service, binary, user or state is left, else 1
  install.ps1 -CoreOnly <join-arg>        install without the agent part
  install.ps1 -DesktopUser <name> ...     who sits at the screen: desktop control runs for this user (default: who runs the installer)
  -WhatIf                                 parse the argument and check every checksum; change nothing

The agent part: a system install needs it and stops with a plain error when it cannot be installed. An install for one
user never has it (it takes an Administrator to put in). The task TrellisAux runs it from the start of Windows: it runs
%ProgramData%\Trellis\aux-run.cmd, which asks the core for the folder of the active agent part each time it starts.

<join-arg> is t7.<base64url(JSON)> printed by `trellisd node invite --os windows`, JSON keys:
  v (1), get_url, overlord_host, overlord_node_key, realm_id, realm_pub, epoch, sums_sha256, invite, authkey, os.
Trust: the pasted line pins the SHA-256 of this script; the join argument pins the SHA-256 of SHA256SUMS, which
pins windows-amd64/trellisd.exe, windows-amd64/trellis-boot.exe and policy/*. Nothing outside a private temp dir
is written before every check passes. The auth key and the invite are never printed.

User mode layout (default): everything under %LOCALAPPDATA%\Trellis (bin, core, config, policy, logs); a per-user scheduled
task "TrellisBoot-User" (At log on, least privilege, restart on failure) runs trellis-boot as you; it starts when you log in.
It refuses (exit 3) while a system install (service TrellisBoot) is running. trellis-boot swaps and rolls back trellisd in
that folder by rename-and-restart, as in system mode.

System mode layout: binaries in C:\Program Files\Trellis\bin; state in %ProgramData%\Trellis\core with the vault DACL
(protected, SYSTEM and Administrators only, inherited); config %ProgramData%\Trellis\config\core.toml; policy
%ProgramData%\Trellis\policy. The Windows service TrellisBoot (LocalSystem, automatic start, restart without limit; registered by
`trellis-boot.exe install`) runs trellis-boot. The binaries sit at the same path on every install and upgrade: an
upgrade stops the service, swaps the files in place and starts it again. A boot task left by sprint 7-11 is
stopped and unregistered first (migration); state and pin are untouched.

Exit codes (same as install.sh):
  0  joined (link up), uninstall done, -Check found nothing left, or -WhatIf checks passed
  1  -Check (or -Uninstall -Purge) found leftovers
  2  usage: bad, missing or unknown-version join argument
  3  environment: not Administrator (-Mode system), a system install is running (user mode), not Windows, unsupported architecture
  4  download failed
  5  checksum mismatch (SHA256SUMS against sums_sha256, or a file against SHA256SUMS)
  6  install failed (files, config, key files, `trellisd realm pin`, the agent part or the boot task)
  7  the core did not report the link up within 60 s, or the agent part did not report ready within 120 s
  8  quarantined: installed and running, waiting for `trellisd node approve <id>` on the overlord
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Position = 0)][string]$JoinArg = '',
    [string]$From = '',
    [switch]$Uninstall,
    [switch]$Purge,
    [switch]$Check,
    [switch]$Overlord,
    [string]$AuthKeyFile = '',
    [ValidateSet('user', 'system')][string]$Mode = 'user',
    [switch]$Isolation,  # R33 card 4a: also install the optional admin helper trellis-priv (one UAC prompt) so agents get their own OS accounts
    [switch]$CoreOnly,   # install without the agent part (tests, and a machine that is meant to have none)
    [string]$DesktopUser = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Join-Path needs the drive to exist; Combine does not (pwsh on Linux runs the -WhatIf test).
function Join-TrellisPath([string]$A, [string]$B) { [System.IO.Path]::Combine($A, $B) }

$TaskName = 'TrellisBoot'      # the sprint 7-11 scheduled task, only migrated away
$ServiceName = 'TrellisBoot'   # the SCM service (E24-S03)
$AuxTaskName = 'TrellisAux'    # the agent part: a scheduled task that runs aux-run.cmd as SYSTEM
$WaitS = 60
$AgentWaitS = 120
$ProgramFilesDir = if ($env:ProgramFiles) { $env:ProgramFiles } else { 'C:\Program Files' }
$ProgramDataDir = if ($env:ProgramData) { $env:ProgramData } else { 'C:\ProgramData' }
# An elevated session with no -Mode keeps today's system install (the install line printed by `trellisd node invite` is run from an
# Administrator prompt); a normal session gets the user install.
if (-not $PSBoundParameters.ContainsKey('Mode') -and [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT) {
    if ((New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { $Mode = 'system' }
}
$UserTaskName = 'TrellisBoot-User'   # R33: the per-user logon task (core/internal/install UserTaskName)
$LocalAppDataDir = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-TrellisPath ([System.Environment]::GetFolderPath('UserProfile')) 'AppData\Local' }
if ($Mode -eq 'user') {
    # Same layout as core/internal/install LayoutFor(ModeUser): one folder, no Program Files, no ProgramData.
    $TrellisPF = Join-TrellisPath $LocalAppDataDir 'Trellis'
    $Bin = Join-TrellisPath $TrellisPF 'bin'
    $BrowserDir = Join-TrellisPath $TrellisPF 'browser'
    $DataDir = $TrellisPF
    $ConfigDir = Join-TrellisPath $DataDir 'config'
    $PolicyDir = Join-TrellisPath $ConfigDir 'policy'
} else {
    $TrellisPF = Join-TrellisPath $ProgramFilesDir 'Trellis'
    $Bin = Join-TrellisPath $TrellisPF 'bin'
    $BrowserDir = Join-TrellisPath $TrellisPF 'browser'
    $DataDir = Join-TrellisPath $ProgramDataDir 'Trellis'
    $ConfigDir = Join-TrellisPath $DataDir 'config'
    $PolicyDir = Join-TrellisPath $DataDir 'policy'
}
$State = Join-TrellisPath $DataDir 'core'
$Fleetd = Join-TrellisPath $State 'fleetd'
$AgentsDir = Join-TrellisPath $DataDir 'agents'
$WorkspacesDir = Join-TrellisPath $DataDir 'ws'
$ArchiveDir = Join-TrellisPath $DataDir 'archive'
$LogsDir = Join-TrellisPath $DataDir 'logs'
$ConfigFile = Join-TrellisPath $ConfigDir 'core.toml'
$Utf8 = New-Object System.Text.UTF8Encoding $false

# Pinned win64 browser from packaging/platform-pack.json (chromium_win64).
$BrowserZipName = 'chrome-headless-shell-win64.zip'
$BrowserZipSha256 = '9655950dfeddf565561cd64cfe8ee716ccd6482fa3798503b632219efc65a71e'
$BrowserBinRel = 'chrome-headless-shell-win64/chrome-headless-shell.exe'
$BrowserBinSha256 = 'c8522395b1e3c0cb9c86308b4a963abf6a2bb49d28acddb76ca26fe8b68a3be5'

# Fail <code> <message>: thrown as "E<code>: <message>" and turned into the exit code by the main block.
function Fail([int]$Code, [string]$Message) { throw "E${Code}: $Message" }

function ConvertFrom-TrellisJoinArg([string]$Arg) {
    if ($Arg -notmatch '^t7\.') {
        if ($Arg -match '^(t[0-9]+)\.') { Fail 2 "unknown join argument version '$($Matches[1])' (this installer reads t7)" }
        Fail 2 'the join argument must start with t7.'
    }
    $b = $Arg.Substring(3).Replace('-', '+').Replace('_', '/')
    if ($b -notmatch '^[A-Za-z0-9+/]+=*$') { Fail 2 'join argument is not base64url' }
    switch ($b.Length % 4) { 1 { Fail 2 'join argument is not base64url' } 2 { $b += '==' } 3 { $b += '=' } }
    try { $o = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)) | ConvertFrom-Json }
    catch { Fail 2 'join argument is not base64url JSON' }
    if ($null -eq $o -or $o -isnot [System.Management.Automation.PSCustomObject]){ Fail 2 'join argument is not a JSON object' }
    $j = @{}
    foreach ($k in 'v', 'get_url', 'overlord_host', 'overlord_node_key', 'realm_id', 'realm_pub', 'epoch',
        'sums_sha256', 'invite', 'authkey', 'os') {
        $p = $o.PSObject.Properties[$k]
        $j[$k] = if ($null -eq $p -or $null -eq $p.Value) { '' } else { [string]$p.Value }
    }
    if ($j.v -ne '1') { Fail 2 "unknown join argument version v=$($j.v) (this installer reads v 1)" }
    $j.get_url = $j.get_url.TrimEnd('/')
    $j.sums_sha256 = $j.sums_sha256.ToLowerInvariant()
    $rules = [ordered]@{
        get_url = '^https?://[A-Za-z0-9._:/-]+$'; overlord_host = '^[A-Za-z0-9._-]+$'
        overlord_node_key = '^[A-Za-z0-9:._-]+$'; realm_id = '^[A-Za-z0-9._:-]+$'; realm_pub = '^[0-9a-fA-F]{64}$'
        epoch = '^[1-9][0-9]*$'; sums_sha256 = '^[0-9a-f]{64}$'; authkey = '^[A-Za-z0-9_-]+$'
    }
    foreach ($k in $rules.Keys) { if ($j[$k] -cnotmatch $rules[$k]) { Fail 2 "join argument: bad $k" } }
    if ($j.invite -ne '' -and $j.invite -cnotmatch '^[A-Za-z0-9_=-]+$') { Fail 2 'join argument: bad invite' }
    if ($j.os -ne 'windows') { Fail 2 "join argument is for os '$($j.os)'; use install.sh on Linux" }
    return $j
}

# .NET, not Get-FileHash: in Windows PowerShell 5.1 that is a script function, and under `powershell -File install.ps1 -WhatIf`
# it returns nothing. CryptoServiceProvider also works where Windows enforces FIPS.
function Get-TrellisSha256([string]$Path) {
    try {
        $sha = New-Object System.Security.Cryptography.SHA256CryptoServiceProvider
        $in = [System.IO.File]::OpenRead($Path)
        try { return [System.BitConverter]::ToString($sha.ComputeHash($in)).Replace('-', '').ToLowerInvariant() }
        finally { $in.Dispose(); $sha.Dispose() }
    } catch { Fail 6 "cannot read $Path to check it: $($_.Exception.Message)" }
}

# Read-TrellisSums: SHA256SUMS (sha256sum format) as name -> hash, after checking its own hash.
function Read-TrellisSums([string]$Path, [string]$Want) {
    $got = Get-TrellisSha256 $Path
    if ($got -ne $Want.ToLowerInvariant()) { Fail 5 "SHA256SUMS does not match the join argument (got $got); nothing installed" }
    $sums = @{}
    foreach ($line in [System.IO.File]::ReadAllLines($Path)) {
        if ($line.Trim() -eq '') { continue }
        if ($line -notmatch '^([0-9a-fA-F]{64}) [ *]?(\S+)$') { Fail 5 "SHA256SUMS has a bad line" }
        $name = $Matches[2]
        if ($name -match '(^/|\\|(^|/)\.\.(/|$))') { Fail 5 "SHA256SUMS names an unsafe path $name" }
        $sums[$name] = $Matches[1].ToLowerInvariant()
    }
    return $sums
}

# Test-TrellisFile: a fetched file must hash to its SHA256SUMS entry.
function Test-TrellisFile([hashtable]$Sums, [string]$Name, [string]$Path) {
    if (-not $Sums.ContainsKey($Name)) { Fail 5 "SHA256SUMS does not list $Name" }
    $got = Get-TrellisSha256 $Path
    if ($got -ne $Sums[$Name]) { Fail 5 "$Name does not match SHA256SUMS (got $got); nothing installed" }
}

function Get-TrellisFile([hashtable]$J, [string]$Name, [string]$Dest) {
    [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Dest))
    if ($From -ne '') {
        $src = Join-TrellisPath $From ($Name -replace '/', [System.IO.Path]::DirectorySeparatorChar)
        try { [System.IO.File]::Copy($src, $Dest, $true) } catch { Fail 4 "cannot read $Name from $From" }
    } else {
        try { Invoke-WebRequest -UseBasicParsing -Uri "$($J.get_url)/$Name" -OutFile $Dest }
        catch { Fail 4 "cannot download $($J.get_url)/$Name" }
    }
}

# Set-VaultAcl: the vault DACL (internal/vault/vault_windows.go): protected, SYSTEM and Administrators, inherited.
function Set-VaultAcl([string]$Path) {
    # User mode: the folder lives in your profile, already private to you, SYSTEM and Administrators; there is no wall to
    # build against agents (they run as you). Leave the inherited ACL alone.
    if ($Mode -eq 'user') { return }
    # The SYSTEM + Administrators DACL goes on the directory only (inheritable); everything below is reset to
    # inherit it. (/grant with /T strips inheritance from each file and leaves it with no ACE at all, so even
    # SYSTEM is denied the auth key.) icacls takes /setowner only on its own, so the owner is a third call.
    & icacls.exe $Path /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
    if ($LASTEXITCODE -eq 0 -and (Get-ChildItem -LiteralPath $Path -Force | Select-Object -First 1)) {
        & icacls.exe (Join-TrellisPath $Path '*') /reset /T /Q | Out-Null
    }
    if ($LASTEXITCODE -eq 0) { & icacls.exe $Path /setowner '*S-1-5-18' /T /Q | Out-Null }
    if ($LASTEXITCODE -ne 0) { Fail 6 "cannot set the vault DACL on $Path" }
}

function Write-TrellisFile([string]$Path, [string]$Text) {
    $tmp = "$Path.new"
    [System.IO.File]::WriteAllText($tmp, $Text, $Utf8)
    Move-Item -LiteralPath $tmp -Destination $Path -Force -WhatIf:$false
}

# -KeepOther: keys already in the replaced table that the new body does not set stay (an overlord upgrade must keep
# hostname, owner_login, heartbeat_s ... the owner or the demo wrote; losing owner_login locks the owner out of the front door).
function Set-TomlTable([string]$Existing, [string]$Table, [string[]]$BodyLines, [switch]$KeepOther) {
    $out = New-Object System.Collections.Generic.List[string]
    $kept = New-Object System.Collections.Generic.List[string]
    $newKeys = @{}
    foreach ($b in $BodyLines) { if ($b -match '^\s*([A-Za-z0-9_.-]+)\s*=') { $newKeys[$Matches[1]] = $true } }
    $skip = $false
    $pat = '^\s*\[' + [regex]::Escape($Table) + '\]\s*(#.*)?$'
    foreach ($line in ($Existing -split "`r?`n")) {
        if ($line -match '^\s*\[') { $skip = $line -match $pat }
        elseif ($skip -and $KeepOther -and $line -match '^\s*([A-Za-z0-9_.-]+)\s*=' -and -not $newKeys.ContainsKey($Matches[1])) { $kept.Add($line) }
        if (-not $skip) { $out.Add($line) }
    }
    while ($out.Count -gt 0 -and $out[$out.Count - 1] -eq '') { $out.RemoveAt($out.Count - 1) }
    if ($out.Count -gt 0) { $out.Add('') }
    $out.Add("[$Table]")
    foreach ($b in $BodyLines) { $out.Add($b) }
    foreach ($k in $kept) { $out.Add($k) }
    return ($out -join "`n") + "`n"
}

# Get-FleetConfig: the [fleet] table replaced, other tables of an existing core.toml kept.
function Get-FleetConfig([string]$Existing, [string]$AuthKeyFile) {
    $escaped = $AuthKeyFile.Replace('\', '\\')
    return Set-TomlTable $Existing 'fleet' @('enabled = true', "authkey_file = `"$escaped`"")
}

# Set-PaneConfig: the [pane] table replaced with enabled = true and the pinned browser path/hash.
function Set-PaneConfig([string]$Existing, [string]$ChromiumPath, [string]$ChromiumSha256) {
    $escaped = $ChromiumPath.Replace('\', '\\')
    $sha = $ChromiumSha256.ToLowerInvariant()
    return Set-TomlTable $Existing 'pane' @(
        'enabled = true',
        "chromium_path = `"$escaped`"",
        "chromium_sha256 = `"$sha`""
    )
}

function Test-Admin {
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { return $false }
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-Trellisd { & (Join-TrellisPath $Bin 'trellisd.exe') @args }

# --- the agent part (system install) ---
# Same order as core/internal/release/version.go, so this installer and `ctl stage` agree. No [semver] type in 5.1.
function Compare-TrellisVersion([string]$A, [string]$B) {
    $parsed = @(foreach ($v in $A, $B) {
        if ($v -cnotmatch '^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([^+]+))?(?:\+.+)?$') {
            Fail 6 "cannot compare the agent part versions: '$v' is not a version"
        }
        @{ Core = @([long]$Matches[1], [long]$Matches[2], [long]$Matches[3]); Pre = [string]$Matches[4] }
    })
    $x = $parsed[0]; $y = $parsed[1]
    for ($i = 0; $i -lt 3; $i++) {
        if ($x.Core[$i] -ne $y.Core[$i]) { return [math]::Sign($x.Core[$i] - $y.Core[$i]) }
    }
    # A release is newer than its own prereleases.
    if ($x.Pre -ceq '' -or $y.Pre -ceq '') { return [int]($x.Pre -ceq '') - [int]($y.Pre -ceq '') }
    $xs = @($x.Pre.Split('.')); $ys = @($y.Pre.Split('.'))
    for ($i = 0; $i -lt [math]::Min($xs.Count, $ys.Count); $i++) {
        if ($xs[$i] -ceq $ys[$i]) { continue }
        $xn = $xs[$i] -match '^[0-9]+$'; $yn = $ys[$i] -match '^[0-9]+$'
        if ($xn -and $yn) { return [math]::Sign([long]$xs[$i] - [long]$ys[$i]) }
        if ($xn -ne $yn) { if ($xn) { return -1 }; return 1 }
        return [math]::Sign([string]::CompareOrdinal($xs[$i], $ys[$i]))
    }
    return [math]::Sign($xs.Count - $ys.Count)
}

# Get-BundlePlan: 'stage', 'same' or 'older' (the files hold an older agent part than the installed one).
function Get-BundlePlan([string]$Bundle, [string]$Installed) {
    if ($Installed -eq '') { return 'stage' }
    switch (Compare-TrellisVersion $Bundle $Installed) { 1 { return 'stage' } 0 { return 'same' } default { return 'older' } }
}

# The version of the installed agent part ('' = none). Only reads. The caller passes the checked new trellisd.exe: it is
# whole, it knows both folder names, and it is there after an uninstall that kept the state.
function Get-InstalledAgentVersion([string]$Trellisd) {
    if (-not (Test-Path -LiteralPath $State)) { return '' }   # never installed here
    $st = $null
    try { $st = (& $Trellisd ctl status --state-dir $State | Out-String) | ConvertFrom-Json } catch { }
    if ($LASTEXITCODE -ne 0 -or $null -eq $st -or $null -eq $st.release) {
        Fail 6 'cannot read which agent part is installed (trellisd ctl status failed; it needs an Administrator); nothing was changed. -CoreOnly installs without the agent part.'
    }
    $current = [string]$st.release.current
    if ($current -eq '') { return '' }
    return [string]$st.release.slots.$current.version
}

# Get-AgentPartPlan: what is on disk in, the ordered steps of Install-AgentPart out. Settings, starter and task that are
# there stay as they are; the rest is made or renewed on every run. A starter without the task was not put there by an
# installer (any user may create files in ProgramData, and the task runs it as SYSTEM), so it is written again.
function Get-AgentPartPlan([hashtable]$Disk) {
    if ($Disk.Stage) { 'stage' }
    'owner-keys'; 'node'; 'folders'; 'account'
    if (-not $Disk.Settings) { 'settings' }
    'variables'; 'rights'; 'slot-file'
    if (-not ($Disk.Starter -and $Disk.Task)) { 'starter' }
    if (-not $Disk.Task) { 'task' }
}

function Get-AgentPaths {
    $conf = Join-TrellisPath $DataDir 'auxconf'
    return @{
        Conf = $conf; Agents = Join-TrellisPath $conf 'agents'; State = Join-TrellisPath $DataDir 'auxstate'; Logs = $LogsDir
        UiaTmp = Join-TrellisPath $DataDir 'uiatmp'; Log = Join-TrellisPath $LogsDir 'trellis-aux.log'; Node = Join-TrellisPath $Bin 'node.exe'
        Run = Join-TrellisPath $DataDir 'aux-run.cmd'; SlotMjs = Join-TrellisPath $DataDir 'aux-slot.mjs'; SlotCmd = Join-TrellisPath $DataDir 'aux-slot.cmd'
    }
}

function Get-AgentTask {
    if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) { Get-ScheduledTask -TaskName $AuxTaskName -ErrorAction SilentlyContinue }
}

function Get-AgentPartFacts([string]$Agent, [string]$BundlePlan) {
    $paths = Get-AgentPaths
    return @{
        Stage = $BundlePlan -eq 'stage'; Settings = Test-Path -LiteralPath (Join-TrellisPath $paths.Agents "$Agent.toml")
        Starter = Test-Path -LiteralPath $paths.Run; Task = $null -ne (Get-AgentTask)
    }
}

# Resolve-DesktopUser: the given name, else the name in a starter that is kept, else the user running the installer. The name
# goes into aux-run.cmd, which runs as SYSTEM: nothing that means something to cmd.exe may be in it.
function Resolve-DesktopUser([string]$Given, [string]$Kept) {
    $windows = [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT
    $name = if ($Given -ne '') { $Given } elseif ($Kept -ne '') { $Kept }
        elseif ($windows) { [Security.Principal.WindowsIdentity]::GetCurrent().Name } else { [System.Environment]::UserName }
    if ($name -match '["%&|<>^!\r\n]') { Fail 2 "the desktop user '$name' has a character that cannot be used; nothing was changed. Name another one with -DesktopUser" }
    if ($windows) {
        try { [void](New-Object Security.Principal.NTAccount($name)).Translate([Security.Principal.SecurityIdentifier]) }
        catch { Fail 2 "the desktop user '$name' is no account on this machine; nothing was changed. Name the person who sits at the screen with -DesktopUser" }
    }
    return $name
}

# The starter, version 2 (ax0 4.2): it asks the core for the active slot; a core older than 1.5.0 does not know the
# question and exits 2, then aux-slot.mjs reads the old folder.
function Get-StarterText([string]$BinDir, [string]$Data, [string]$User) {
    return (@(
        '@echo off'
        'rem kheira-starter 2'
        ':loop'
        'set SLOTDIR='
        "set TRELLIS_UIA_USER=$User"
        "set TEMP=$Data\uiatmp"
        "set TMP=$Data\uiatmp"
        "`"$BinDir\trellisd.exe`" ctl slot-dir --cmd > `"$Data\aux-slot.cmd`" 2>nul"
        "if errorlevel 1 `"$BinDir\node.exe`" `"$Data\aux-slot.mjs`" > `"$Data\aux-slot.cmd`""
        "call `"$Data\aux-slot.cmd`""
        "`"$BinDir\node.exe`" `"%SLOTDIR%\node_modules\@trellis\aux-node\src\main.js`" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config `"$Data\auxconf`" --aux-state `"$Data\auxstate`" --interval-ms 1000 >> `"$Data\logs\trellis-aux.log`" 2>&1"
        'ping -n 4 127.0.0.1 >nul'
        'goto loop'
    ) -join "`r`n") + "`r`n"
}

# "aux" is a reserved name in Windows: files under the old folder need the \\?\ form.
function Get-SlotFileText([string]$Data) {
    $old = "$Data\aux".Replace('\', '\\')
    return (@(
        "import fs from 'node:fs';"
        "const s = JSON.parse(fs.readFileSync('\\\\?\\$old\\state.json', 'utf8'));"
        "console.log('set SLOT=' + s.current);"
        "console.log('set SLOTDIR=$old\\' + s.current);"
    ) -join "`n") + "`n"
}

# Welcome fills in the model the owner chooses.
function Get-AgentSettingsText([string]$Agent) {
    if ($Agent -eq 'overlord') { $role = 'planner'; $persona = "You are the Kheira overlord, the planner for the owner's machines." }
    else { $role = 'tester'; $persona = "You are a Kheira minion agent. You do the owner's missions on this machine." }
    return (@(
        "persona = `"$persona`""
        "role = `"$role`""
        'model = "deepseek/deepseek-v4-flash-0731"'
        'toolsets = ["files", "web", "memory", "history", "escalation", "pane", "skills"]'
    ) -join "`n") + "`n"
}

# Deleted first, so that the new file belongs to the Administrator also when another user had made one with that name.
function Write-StarterFile([string]$Path, [string]$Text) {
    [System.IO.File]::Delete($Path)
    [System.IO.File]::WriteAllText($Path, $Text, $Utf8)
}

function Get-MachineVariable([string]$Name) { return [System.Environment]::GetEnvironmentVariable($Name, 'Machine') }
function Set-MachineVariable([string]$Name, [string]$Value) { [System.Environment]::SetEnvironmentVariable($Name, $Value, 'Machine') }

function Grant-DesktopUser([string]$User, [string]$Folder) {
    & icacls.exe $Folder /grant "${User}:(OI)(CI)M" /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "cannot give $User the rights on $Folder" }
}

function Register-AgentTask([string]$RunFile) {
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$RunFile`""
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName $AuxTaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Kheira agent part' | Out-Null
}

function Copy-AgentNode([string]$To) {
    $slot = (Invoke-Trellisd ctl slot-dir --state-dir $State | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $slot -eq '') { throw 'the core names no active agent part (its message is above)' }
    $from = Join-TrellisPath $slot 'node.exe'
    if ($from -match '^[A-Za-z]:\\') { $from = "\\?\$from" }   # the slot can sit in the old folder "aux"
    [System.IO.File]::Copy($from, $To, $true)
}

function Add-AgentAccount([string]$Agent) {
    $ledger = Join-TrellisPath $State 'ledger.db'
    $have = @(Invoke-Trellisd ctl agent list --state-dir $State --ledger $ledger)
    if ($LASTEXITCODE -ne 0) { throw 'cannot list the agent accounts (the message is above)' }
    if (@($have | ForEach-Object { ([string]$_ -split "`t")[0] }) -ccontains $Agent) { return }
    Invoke-Trellisd ctl agent create --state-dir $State --ledger $ledger $Agent | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "cannot create the agent account $Agent (the message is above)" }
}

# Runs after the change has begun and before the service starts (ctl stage and ctl agent create need the ledger lock, and a
# second writer beside a running serve corrupts its head). A failure ends the installer; a machine that had an agent part
# gets its service and task started again first. owner-keys.json and node.exe are renewed on every run, so running the
# installer again repairs a failed copy.
function Install-AgentPart([string[]]$Plan, [string]$Work, [bool]$Had, [string]$Agent, [string]$User) {
    $keys = Join-TrellisPath $Work 'owner-keys.json'
    $paths = Get-AgentPaths
    try {
        foreach ($step in $Plan) {
            switch ($step) {
                'stage' {
                    Invoke-Trellisd ctl stage (Join-TrellisPath $Work 'aux-windows-amd64.tar') (Join-TrellisPath $Work 'aux-windows-amd64.sig.json') --activate --state-dir $State --owner-keys $keys | Out-Host
                    if ($LASTEXITCODE -ne 0) { throw 'trellisd ctl stage refused it (its message is above)' }
                }
                'owner-keys' {
                    # The staged slot starts in probation; `trellisd serve` ends it by reading the SYSTEM owner keys
                    # (%ProgramData%\Trellis\config\owner-keys.json). Without them probation never clears.
                    try { [System.IO.File]::Copy($keys, (Join-TrellisPath $ConfigDir 'owner-keys.json'), $true) }
                    catch { throw "owner-keys.json could not be copied ($($_.Exception.Message))" }
                }
                'node' { Copy-AgentNode $paths.Node }
                'folders' { foreach ($d in $paths.Agents, $paths.State, $paths.Logs, $paths.UiaTmp) { [void][System.IO.Directory]::CreateDirectory($d) } }
                'account' { Add-AgentAccount $Agent }
                'settings' { Write-TrellisFile (Join-TrellisPath $paths.Agents "$Agent.toml") (Get-AgentSettingsText $Agent) }
                'variables' {
                    # The backup looks for the agent settings and learned skills in these two folders.
                    Set-MachineVariable 'TRELLIS_AUX_CONFIG' $paths.Conf
                    Set-MachineVariable 'TRELLIS_AUX_STATE' $paths.State
                }
                'rights' { Grant-DesktopUser $User $paths.UiaTmp }
                'slot-file' { Write-StarterFile $paths.SlotMjs (Get-SlotFileText $DataDir) }
                'starter' {
                    Write-StarterFile $paths.SlotCmd ''   # the starter fills it; made here so that no other user can own it
                    Write-StarterFile $paths.Run (Get-StarterText $Bin $DataDir $User)
                }
                'task' { Register-AgentTask $paths.Run }
                default { throw "unknown step $step" }
            }
        }
    } catch {
        $why = $_.Exception.Message
        $service = "the $ServiceName service is not started"
        if ($Had) {
            try {
                Start-Service -Name $ServiceName; $service = "the $ServiceName service was started again"
                if (Get-AgentTask) { Start-ScheduledTask -TaskName $AuxTaskName }
            } catch { $service = "the $ServiceName service or the task $AuxTaskName did not start again ($($_.Exception.Message))" }
        }
        Fail 6 "the agent part was not installed: $why; $service. Run the installer again, or use -CoreOnly to install without the agent part."
    }
}

# What was written to the log after the first $From bytes. The starter holds the file open for writing.
function Get-LogSince([string]$Path, [long]$From) {
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    $in = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, ([System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete))
    try {
        if ($in.Length -ge $From) { [void]$in.Seek($From, [System.IO.SeekOrigin]::Begin) }
        return (New-Object System.IO.StreamReader($in, $Utf8)).ReadToEnd()
    } finally { $in.Dispose() }
}

function Start-AgentPart([string]$Agent) {
    $log = (Get-AgentPaths).Log
    $before = if (Test-Path -LiteralPath $log) { (Get-Item -LiteralPath $log).Length } else { 0 }
    try { Start-ScheduledTask -TaskName $AuxTaskName }
    catch { Fail 7 "Kheira is installed, but the agent part did not start: the task $AuxTaskName says: $($_.Exception.Message)" }
    Write-Host "trellis install: waiting up to ${AgentWaitS}s for the agent part"
    $text = ''
    for ($i = 0; $i -lt $AgentWaitS; $i++) {
        Start-Sleep -Seconds 1
        $text = Get-LogSince $log $before
        if ($text.Contains('aux-node ready')) { Write-Host "trellis install: the agent part is running ($Agent)"; return }
    }
    $tail = if ($text.Trim() -eq '') { '(nothing was written)' } else { @($text.TrimEnd() -split "`r?`n" | Select-Object -Last 20) -join "`n" }
    Fail 7 "Kheira is installed, but the agent part is not ready after ${AgentWaitS}s. Run the installer again; last lines of ${log}:`n$tail"
}

# Ending a task can leave the programs it started: end the starter's cmd.exe first (it starts node.exe again), then node.exe,
# until both are gone (a running node.exe cannot be replaced or removed).
function Stop-AgentTask {
    if (Get-AgentTask) { Stop-ScheduledTask -TaskName $AuxTaskName -ErrorAction SilentlyContinue }
    if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { return }
    $paths = Get-AgentPaths
    for ($i = 0; $i -lt 20; $i++) {
        $left = @(Get-CimInstance Win32_Process -Filter "Name='cmd.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
            ($_.Name -eq 'cmd.exe' -and ([string]$_.CommandLine).IndexOf($paths.Run, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
            ($_.Name -eq 'node.exe' -and $_.ExecutablePath -eq $paths.Node)
        } | Sort-Object Name)
        if ($left.Count -eq 0) { return }
        foreach ($p in $left) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 500
    }
}

function Remove-AgentTask {
    Stop-AgentTask
    if (Get-AgentTask) { Unregister-ScheduledTask -TaskName $AuxTaskName -Confirm:$false }
}

# Only the values this installer sets: the folders they name are gone after -Purge.
function Remove-AgentVariables {
    $paths = Get-AgentPaths
    foreach ($v in @(@('TRELLIS_AUX_CONFIG', $paths.Conf), @('TRELLIS_AUX_STATE', $paths.State))) {
        if ((Get-MachineVariable $v[0]) -eq $v[1]) { Set-MachineVariable $v[0] '' }
    }
}

function Install-Trellis {
    # -Overlord (spec 013 decision 7, E24-S08): the same signed artifact, role overlord, no join argument; -From is the dist dir.
    if ($Overlord) {
        if ($JoinArg -ne '') { Fail 2 '-Overlord takes no join argument' }
        if ($From -eq '') { Fail 2 'usage: install.ps1 -Overlord -From <dist dir> [-AuthKeyFile <file>]' }
        $j = @{ get_url = ''; authkey = '' }
        if ($AuthKeyFile -ne '') {
            if (-not (Test-Path -LiteralPath $AuthKeyFile -PathType Leaf)) { Fail 2 "-AuthKeyFile $AuthKeyFile is not a file" }
            $j.authkey = ([System.IO.File]::ReadAllText($AuthKeyFile)).Trim()
        }
    } else {
        if ($JoinArg -eq '') { Fail 2 'usage: install.ps1 [-From <dir>] <join-arg> | -Overlord -From <dir> | -Uninstall [-Purge]' }
        $j = ConvertFrom-TrellisJoinArg $JoinArg
    }
    if ($From -ne '' -and -not (Test-Path -LiteralPath $From -PathType Container)) { Fail 2 "-From $From is not a directory" }
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if (-not $WhatIfPreference) {
        if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { Fail 3 'install.ps1 is for Windows; use install.sh on Linux' }
        if ($arch -ne 'AMD64') { Fail 3 "unsupported architecture $arch (amd64 only)" }
        if ($Mode -eq 'system' -and -not (Test-Admin)) { Fail 3 'run as Administrator (or leave out -Mode system to install for your user, no admin needed)' }
        if ($Isolation -and $Mode -ne 'user') { Fail 2 '-Isolation adds the admin helper to a user install; leave out -Mode system (a system install already has isolation)' }
        if ($Mode -eq 'user') { Assert-NoRunningSystemInstall }
    }
    $work = Join-TrellisPath ([System.IO.Path]::GetTempPath()) ('trellis-install-' + [guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($work)
    try {
        # 1. SHA256SUMS against the join argument, then every file against SHA256SUMS, all before installing.
        Get-TrellisFile $j 'SHA256SUMS' (Join-TrellisPath $work 'SHA256SUMS')
        $wantSums = if ($Overlord) { Get-TrellisSha256 (Join-TrellisPath $work 'SHA256SUMS') } else { $j.sums_sha256 }
        $sums = Read-TrellisSums (Join-TrellisPath $work 'SHA256SUMS') $wantSums
        $names = @('windows-amd64/trellisd.exe', 'windows-amd64/trellis-boot.exe') + $(if ($Isolation) { @('windows-amd64/trellis-priv.exe') } else { @() }) +
            @($sums.Keys | Where-Object { $_ -like 'policy/*' -and $_ -notlike '*.sig.json' } | Sort-Object)
        foreach ($n in $names) {
            $dest = Join-TrellisPath $work ($n -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            Get-TrellisFile $j $n $dest
            Test-TrellisFile $sums $n $dest
        }
        Write-Host "trellis install: checksums ok: SHA256SUMS and $($names.Count) files"

        $hasBrowser = $false
        $wantZipSha = if ($env:TRELLIS_BROWSER_SHA256) { $env:TRELLIS_BROWSER_SHA256.ToLowerInvariant() } else { $BrowserZipSha256 }
        $wantBinSha = if ($env:TRELLIS_BROWSER_BIN_SHA256) { $env:TRELLIS_BROWSER_BIN_SHA256.ToLowerInvariant() } else { $BrowserBinSha256 }
        $browserEntry = $sums.Keys | Where-Object { $_ -eq $BrowserZipName -or $_ -like "*/$BrowserZipName" } | Select-Object -First 1
        $browserStage = Join-TrellisPath $work 'browser'
        if ($null -eq $browserEntry -or $browserEntry -eq '') {
            Write-Host "trellis install: browser zip ($BrowserZipName) not in SHA256SUMS; skipping [pane]"
        } else {
            $zipDest = Join-TrellisPath $work $BrowserZipName
            Get-TrellisFile $j $browserEntry $zipDest
            Test-TrellisFile $sums $browserEntry $zipDest
            $gotZipSha = Get-TrellisSha256 $zipDest
            if ($gotZipSha -ne $wantZipSha) { Fail 5 "$BrowserZipName does not match pinned sha256 (got $gotZipSha); nothing installed" }
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [System.IO.Compression.ZipFile]::ExtractToDirectory($zipDest, $browserStage)
            $stageBin = Join-TrellisPath $browserStage ($BrowserBinRel -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            if (-not (Test-Path -LiteralPath $stageBin -PathType Leaf)) { Fail 5 "$BrowserZipName is missing $BrowserBinRel; nothing installed" }
            $gotBinSha = Get-TrellisSha256 $stageBin
            if ($gotBinSha -ne $wantBinSha) { Fail 5 "$BrowserBinRel does not match pinned binary_sha256 (got $gotBinSha); nothing installed" }
            $hasBrowser = $true
            Write-Host "trellis install: browser ok: $BrowserZipName"
        }

        # A system install needs the agent part: fetch and check it here, before anything on the machine changes. An
        # install for one user cannot put it in (trellisd ctl needs an Administrator) and stays core-only.
        $agentSteps = @(); $hadAgentPart = $false
        if ($CoreOnly) { Write-Host 'trellis install: -CoreOnly: core-only install, without the agent part' }
        elseif ($Mode -eq 'user') { Write-Host 'trellis install: core-only install: an install for one user has no agent part' }
        else {
            $auxTar = 'aux-windows-amd64.tar'; $auxSig = 'aux-windows-amd64.sig.json'; $auxKeys = 'owner-keys.json'
            try {
                foreach ($f in $auxTar, $auxSig, $auxKeys) {
                    if (-not $sums.ContainsKey($f)) { Fail 5 "SHA256SUMS does not list $f" }
                    Get-TrellisFile $j $f (Join-TrellisPath $work $f)
                    Test-TrellisFile $sums $f (Join-TrellisPath $work $f)
                }
            } catch {
                if ($_.Exception.Message -match '^E(\d+): (.*)$') {
                    Fail ([int]$Matches[1]) "the agent part cannot be installed, nothing was changed: $($Matches[2]). -CoreOnly installs without the agent part."
                }
                throw
            }
            $agentVersion = ''
            try { $agentVersion = [string]([System.IO.File]::ReadAllText((Join-TrellisPath $work $auxSig)) | ConvertFrom-Json).version } catch { }
            if ($agentVersion -eq '') { Fail 6 "the agent part cannot be installed, nothing was changed: $auxSig names no version" }
            $installed = Get-InstalledAgentVersion (Join-TrellisPath (Join-TrellisPath $work 'windows-amd64') 'trellisd.exe')
            $bundlePlan = Get-BundlePlan $agentVersion $installed
            $hadAgentPart = $installed -ne ''
            if ($bundlePlan -eq 'older') { Fail 6 "the agent part in these files is version $agentVersion, older than the installed $installed; nothing was changed" }
            if ($bundlePlan -eq 'same') { Write-Host "trellis install: agent part: already at $installed" }
            else { Write-Host "trellis install: agent part: version $agentVersion will be installed" }
            $agent = if ($Overlord) { 'overlord' } else { 'missioner' }
            $agentSteps = @(Get-AgentPartPlan (Get-AgentPartFacts $agent $bundlePlan))
            $starterUser = ''
            if ($agentSteps -notcontains 'starter' -and [System.IO.File]::ReadAllText((Get-AgentPaths).Run) -match '(?m)^set TRELLIS_UIA_USER=([^\r\n]+)') { $starterUser = $Matches[1] }
            $screenUser = Resolve-DesktopUser $DesktopUser $starterUser
            Write-Host "trellis install: desktop control runs for $screenUser (-DesktopUser <name> names another one)"
            if ($starterUser -ne '' -and $starterUser -ne $screenUser) { Write-Host "trellis install: $((Get-AgentPaths).Run) is kept as it is and still names $starterUser" }
        }

        if (-not $PSCmdlet.ShouldProcess($DataDir, "install Trellis ($Mode mode), write config and key files, pin the realm, register and start the boot " + $(if ($Mode -eq 'user') { 'logon task' } else { 'service' }))) { return 0 }

        # 2. Binaries, browser, and policy.
        # Stop-UserTask is user mode only; Remove-OldBootTask and Stop-BootService are system mode only (each is a no-op in the other mode).
        Stop-UserTask
        if ($agentSteps.Count -gt 0) { Stop-AgentTask }
        Remove-OldBootTask
        Stop-BootService
        Get-Process trellis-boot, trellisd, chrome-headless-shell -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        foreach ($d in $Bin, $State, $Fleetd, $ConfigDir, $PolicyDir) { [void][System.IO.Directory]::CreateDirectory($d) }
        Set-VaultAcl $State
        Set-VaultAcl $ConfigDir
        foreach ($n in $names) {
            $src = Join-TrellisPath $work ($n -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            if ($n -like 'policy/*') { $dst = Join-TrellisPath $PolicyDir ($n.Substring(7) -replace '/', '\') } else { $dst = Join-TrellisPath $Bin (Split-Path -Leaf $src) }
            [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $dst))
            [System.IO.File]::Copy($src, $dst, $true)
        }
        if ($hasBrowser) {
            Remove-TrellisTree $BrowserDir
            [void][System.IO.Directory]::CreateDirectory($BrowserDir)
            Copy-Item -Path (Join-TrellisPath $browserStage '*') -Destination $BrowserDir -Recurse -Force
            if ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT) {
                & icacls.exe $BrowserDir /reset /T /Q | Out-Null
                if ($LASTEXITCODE -ne 0) { Fail 6 "cannot reset ACLs on $BrowserDir" }
            }
        }

        # 3. Config, auth key, invite, pin (vault DACL), then `trellisd realm pin`.
        $existing = if (Test-Path -LiteralPath $ConfigFile) { [System.IO.File]::ReadAllText($ConfigFile) } else { '' }
        if ($existing -ne '') { [System.IO.File]::Copy($ConfigFile, "$ConfigFile.bak-$(Get-Date -Format yyyyMMdd-HHmmss)", $true) }
        $cfgText = Get-FleetConfig $existing (Join-TrellisPath $Fleetd 'authkey')
        $GetDir = Join-TrellisPath $DataDir 'get'
        if ($Overlord) {
            $cfgText = Set-TomlTable $existing 'fleet' @('enabled = true', ('authkey_file = "' + (Join-TrellisPath $Fleetd 'authkey').Replace('\', '\\') + '"'), ('get_dir = "' + $GetDir.Replace('\', '\\') + '"')) -KeepOther
        }
        if ($hasBrowser) {
            $chromeExe = Join-TrellisPath $BrowserDir ($BrowserBinRel -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            $cfgText = Set-PaneConfig $cfgText $chromeExe $wantBinSha
        }
        Write-TrellisFile $ConfigFile $cfgText
        if (-not $Overlord -or $j.authkey -ne '') { Write-TrellisFile (Join-TrellisPath $Fleetd 'authkey') ($j.authkey + "`n") }
        if ($Overlord) {
            # Same pin-less path as the minion up to here; the overlord sets its role and fills the get dir from -From.
            Set-VaultAcl $State
            Invoke-Trellisd role set overlord --state-dir $State | Out-Host
            if ($LASTEXITCODE -ne 0) { Fail 6 'trellisd role set overlord failed' }
            [void][System.IO.Directory]::CreateDirectory($GetDir)
            Copy-Item -Path (Join-TrellisPath $From '*') -Destination $GetDir -Recurse -Force
            $pruned = Remove-OldGetDebs $GetDir $From
            if ($pruned.Line) { Write-Host "trellis install: $($pruned.Line)" }
            # release.sh puts the installer scripts under dist/get/; minions fetch <get_url>/install.ps1 and
            # fleetd.BuildInstallLine hashes <GetDir>/install.sh|install.ps1, so they must sit at the top of the get dir.
            $distGet = Join-TrellisPath $From 'get'
            if (Test-Path -LiteralPath $distGet -PathType Container) {
                Copy-Item -Path (Join-TrellisPath $distGet '*') -Destination $GetDir -Recurse -Force
            }
        }
        elseif ($j.invite -ne '') { Write-TrellisFile (Join-TrellisPath $Fleetd 'invite') ($j.invite + "`n") }
        if (-not $Overlord) {
        $pin = '{"realm_id":"' + $j.realm_id + '","realm_pub":"' + $j.realm_pub + '","epoch":' + $j.epoch +
            ',"overlord_node_key":"' + $j.overlord_node_key + '","overlord_host":"' + $j.overlord_host + '"}' + "`n"
        $pinFile = Join-TrellisPath $Fleetd 'pin.json'
        Write-TrellisFile $pinFile $pin
        Set-VaultAcl $State
        Invoke-Trellisd realm pin $pinFile --state-dir $State | Out-Host
        if ($LASTEXITCODE -ne 0) { Fail 6 'trellisd realm pin failed (pinned to another realm? run -Uninstall -Purge first)' }
        }

        # 4. SCM service TrellisBoot (LocalSystem, automatic, restart forever) via `trellis-boot.exe install`, then start.
        #    `trellisd serve` needs its agent endpoint (the default pipe `trellis ctl` and the agent part use), like --socket in the Linux unit.
        $boot = Join-TrellisPath $Bin 'trellis-boot.exe'
        $bootLog = Join-TrellisPath $DataDir 'logs\boot.log'
        $serveArgs = @('--ledger', (Join-TrellisPath $State 'ledger.db'), '--policy', $PolicyDir, '--pipe', '\\.\pipe\trellis-core')
        if ($Mode -eq 'system') {
        try {
            # Upgrade: the service already exists (CreateService would fail with ERROR_SERVICE_EXISTS), so delete it first.
            if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
                & $boot uninstall --mode system | Out-Host
                if ($LASTEXITCODE -ne 0) { & sc.exe delete $ServiceName | Out-Null }
            }
            & $boot install --bin-dir $Bin --state-dir $State --mode system --log $bootLog -- @serveArgs | Out-Host
            if ($LASTEXITCODE -ne 0) { throw "trellis-boot install exited $LASTEXITCODE" }
        } catch { Fail 6 "cannot register the $ServiceName service: $($_.Exception.Message)" }
        }
        # The agent part goes in before the service starts (checked above; no steps for a core-only install).
        if ($agentSteps.Count -gt 0) { Install-AgentPart -Plan $agentSteps -Work $work -Had $hadAgentPart -Agent $agent -User $screenUser }

        if ($Mode -eq 'user') {
            # Register the logon task and start it now. No admin.
            $userInstallArgs = @('install', '--mode', 'user')
            & $boot @userInstallArgs | Out-Host
            if ($LASTEXITCODE -ne 0) { Fail 6 'cannot register the per-user logon task (trellis-boot install --mode user failed)' }
            if ($Isolation) {
                # R33 card 4a: the ONE admin step. trellis-priv copies itself to Program Files and registers a LocalSystem service
                # whose pipe only your SID may open. It serves account.create/delete and acl.apply under your Trellis folder, nothing else.
                $privExe = Join-TrellisPath $Bin 'trellis-priv.exe'
                $ownerSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $privArgs = @('install', '--owner-sid', $ownerSid, '--root', $DataDir, '--homes-dir', (Join-TrellisPath $DataDir 'agents'))
                $privLine = ($privArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '
                $privProc = Start-Process -FilePath $privExe -ArgumentList $privLine -Verb RunAs -Wait -PassThru
                if ($privProc.ExitCode -ne 0) { Fail 6 'cannot install the admin helper (trellis-priv install failed or the Windows admin prompt was declined); Trellis itself is installed and runs as your user' }
                Write-Host 'trellis install: isolation on: admin helper installed (service TrellisPriv)'
            }
        } else {
        # Start-Service blocks and throws when the service stays StartPending: report the state and the boot.log tail.
        try { Start-Service -Name $ServiceName }
        catch { Fail 7 "the $ServiceName service did not start ($($_.Exception.Message)); service state $(Get-BootServiceState); last boot.log lines:`n$(Get-BootLogTail)" }
        }
        # In the same run, seconds after ctl stage: a bundle that nothing runs for 10 minutes is withdrawn.
        if ($agentSteps.Count -gt 0) { Start-AgentPart $agent }

        if ($Overlord) {
            # The agent part runs by now; print the one-time first-run link.
            Invoke-Trellisd setup --state-dir $State --core-config $ConfigFile | Out-Host
            if ($LASTEXITCODE -ne 0) { Fail 6 'trellisd setup failed' }
            Write-Host 'trellis install: overlord installed; open the link above to finish setup'
            return 0
        }
        # 5. Wait for the join.
        Write-Host "trellis install: installed; waiting up to ${WaitS}s for the link to $($j.overlord_host)"
        $st = $null
        for ($i = 0; $i -lt $WaitS; $i++) {
            $st = $null
            try { $st = (Invoke-Trellisd realm status --state-dir $State 2>$null | Out-String) | ConvertFrom-Json } catch { }
            if ($null -ne $st -and $st.state -eq 'connected') {
                $node = if ($st.node_id) { $st.node_id } else { (Invoke-Trellisd node pubkey --state-dir $State 2>$null | Out-String).Trim() }
                Write-Host "trellis install: joined realm $($j.realm_id): link up, node $node"
                return 0
            }
            if ($null -ne $st -and $st.state -eq 'quarantined') {
                $node = if ($st.node_id) { $st.node_id } else { '<node-id>' }
                Write-Host "trellis install: quarantined: $($st.reason)"
                Write-Host "trellis install: approve on the overlord console ($($j.overlord_host)): sudo trellisd node approve $node"
                return 8
            }
            Start-Sleep -Seconds 1
        }
        $last = if ($null -ne $st) { $st.state } else { 'unknown' }
        Fail 7 "the link is not up after ${WaitS}s (last state $last); service $ServiceName is $(Get-BootServiceState); last boot.log lines:`n$(Get-BootLogTail)"
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue -WhatIf:$false
    }
}

# --- TrellisBoot service helpers (T143) ---
function Get-BootServiceState {
    if ($Mode -eq 'user') {
        $t = if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) { Get-ScheduledTask -TaskName $UserTaskName -ErrorAction SilentlyContinue } else { $null }
        if ($null -eq $t) { return 'absent' }
        return "task $($t.State)"
    }
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) { return 'absent' }
    return [string]$svc.Status
}

function Get-BootLogTail {
    $log = Join-TrellisPath $DataDir 'logs\boot.log'
    if (-not (Test-Path -LiteralPath $log)) { return "(no $log)" }
    return ((Get-Content -LiteralPath $log -Tail 20 -ErrorAction SilentlyContinue) -join "`n")
}

# R33: a user install must not start beside a running system install (same node, same pipe).
function Assert-NoRunningSystemInstall {
    if (-not (Get-Command Get-Service -ErrorAction SilentlyContinue)) { return }
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -ne $svc -and [string]$svc.Status -eq 'Running') {
        Fail 3 "a system-level Trellis (the $ServiceName service) is already running on this machine; not installing a second copy beside it. Stop and remove it first, or keep it (-Mode system). Moving it to your user is a separate migration step."
    }
}

function Stop-UserTask {
    if ($Mode -ne 'user') { return }
    if (-not (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue)) { return }
    if (Get-ScheduledTask -TaskName $UserTaskName -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $UserTaskName -ErrorAction SilentlyContinue }
}

# Migration: a TrellisBoot scheduled task from sprint 7-11 is stopped and unregistered; state and pin are untouched.
# H7 (R207): the overlord get folder keeps only the new release .deb(s) and the one installed before them.
# Deletes only trellis_<ver>_amd64.deb files; install scripts, SHA256SUMS, other arches and everything else stay.
# "New" = the debs under $From; "previous" = the highest version among the other debs in $GetDir (compared as numbers).
# Returns @{ Count; Bytes; Line } where Line is the one log line ('' -> $null when nothing was removed).
function Remove-OldGetDebs([string]$GetDir, [string]$From) {
    $rx = '^trellis_(\d+(?:\.\d+)*)(?:[-+~][A-Za-z0-9.+~-]*)?_amd64\.deb$'
    $new = @{}
    foreach ($f in @(Get-ChildItem -LiteralPath $From -File -ErrorAction SilentlyContinue)) { if ($f.Name -match $rx) { $new[$f.Name] = $true } }
    $old = @()
    foreach ($f in @(Get-ChildItem -LiteralPath $GetDir -File -ErrorAction SilentlyContinue)) {
        if ($f.Name -match $rx -and -not $new.ContainsKey($f.Name)) {
            $nums = @($Matches[1] -split '\.' | ForEach-Object { [long]$_ })
            $old += [pscustomobject]@{ File = $f; Key = (($nums + @(0, 0, 0, 0, 0, 0))[0..5] | ForEach-Object { '{0:D12}' -f $_ }) -join '.' }
        }
    }
    if ($new.Count -eq 0) { return [pscustomobject]@{ Count = 0; Bytes = 0L; Line = $null } }   # nothing new was copied: keep everything
    $sorted = @($old | Sort-Object -Property Key -Descending)
    $count = 0; $bytes = 0L
    for ($i = 1; $i -lt $sorted.Count; $i++) {
        $bytes += $sorted[$i].File.Length
        Remove-Item -LiteralPath $sorted[$i].File.FullName -Force
        $count++
    }
    $line = $null
    if ($count -gt 0) { $line = "removed $count old packages ($([math]::Round($bytes / 1MB)) MB)" }
    return [pscustomobject]@{ Count = $count; Bytes = $bytes; Line = $line }
}

function Remove-OldBootTask {
    if ($Mode -eq 'user') { return }
    if (-not (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue)) { return }
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "trellis install: migrated: removed the old $TaskName scheduled task"
    }
}

# Upgrade in place: stop the service so the exe files can be swapped at the same path (never renamed).
function Stop-BootService {
    if ($Mode -eq 'user') { return }
    if (-not (Get-Command Get-Service -ErrorAction SilentlyContinue)) { return }
    if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
        Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    }
}

function Remove-TrellisTree([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue
    if ((Test-Path -LiteralPath $Path) -and [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT) {
        & takeown.exe /F $Path /A /R /D Y 2>$null | Out-Null
        & icacls.exe $Path /grant '*S-1-5-32-544:(OI)(CI)F' /T /C /Q 2>$null | Out-Null
        Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Remove-AgentUsers {
    if (Get-Command Get-LocalUser -ErrorAction SilentlyContinue) {
        foreach ($u in @(Get-LocalUser -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'trellis-a-*' })) {
            Remove-LocalUser -Name $u.Name -ErrorAction SilentlyContinue
        }
    }
    if ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT -and (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) {
        foreach ($p in @(Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue | Where-Object { $_.LocalPath -and (Split-Path -Leaf $_.LocalPath) -like 'trellis-a-*' })) {
            try { Remove-CimInstance -InputObject $p -ErrorAction SilentlyContinue } catch { }
            if ($p.LocalPath -and (Test-Path -LiteralPath $p.LocalPath)) { Remove-TrellisTree $p.LocalPath }
        }
    }
    if ($env:SystemDrive) {
        $usersRoot = Join-TrellisPath $env:SystemDrive 'Users'
        if (Test-Path -LiteralPath $usersRoot) {
            foreach ($d in @(Get-ChildItem -LiteralPath $usersRoot -Filter 'trellis-a-*' -ErrorAction SilentlyContinue)) {
                Remove-TrellisTree $d.FullName
            }
        }
    }
    Remove-TrellisTree $AgentsDir
    Remove-TrellisTree $WorkspacesDir
}

function Test-TrellisClean {
    $left = 0
    $nonState = 0
    if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) {
        $tn = if ($Mode -eq 'user') { $UserTaskName } else { $TaskName }
        if (Get-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue) {
            Write-Host "leftover service: scheduled task $tn"
            $left++; $nonState++
        }
    }
    if ($Mode -eq 'system' -and (Get-Command Get-Service -ErrorAction SilentlyContinue) -and (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
        Write-Host "leftover service: $ServiceName"
        $left++; $nonState++
    }
    if ($Mode -eq 'system') {
        if (Get-AgentTask) {
            Write-Host "leftover service: scheduled task $AuxTaskName"
            $left++; $nonState++
        }
        $paths = Get-AgentPaths
        foreach ($f in $paths.Run, $paths.SlotMjs, $paths.SlotCmd) {
            if (Test-Path -LiteralPath $f) {
                Write-Host "leftover starter: $f"
                $left++; $nonState++
            }
        }
    }
    $binHit = $false
    foreach ($b in (Join-TrellisPath $Bin 'trellisd.exe'), (Join-TrellisPath $Bin 'trellis-boot.exe')) {
        if (Test-Path -LiteralPath $b) {
            Write-Host "leftover binary: $b"
            $left++; $nonState++; $binHit = $true
        }
    }
    if (Test-Path -LiteralPath $BrowserDir) {
        Write-Host "leftover browser: $BrowserDir"
        $left++; $nonState++; $binHit = $true
    }
    if ($Mode -eq 'system' -and -not $binHit -and (Test-Path -LiteralPath $TrellisPF)) {
        Write-Host "leftover binary: $TrellisPF"
        $left++; $nonState++
    }
    if ($Mode -eq 'system' -and (Get-Command Get-LocalUser -ErrorAction SilentlyContinue)) {
        foreach ($u in @(Get-LocalUser -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'trellis-a-*' })) {
            Write-Host "leftover user: $($u.Name)"
            $left++; $nonState++
        }
    }
    if ($Mode -eq 'system' -and [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT -and (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) {
        foreach ($p in @(Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue | Where-Object { $_.LocalPath -and (Split-Path -Leaf $_.LocalPath) -like 'trellis-a-*' })) {
            Write-Host "leftover profile: $($p.LocalPath)"
            $left++; $nonState++
        }
    }
    if ($Mode -eq 'system' -and $env:SystemDrive) {
        $usersRoot = Join-TrellisPath $env:SystemDrive 'Users'
        if (Test-Path -LiteralPath $usersRoot) {
            foreach ($d in @(Get-ChildItem -LiteralPath $usersRoot -Filter 'trellis-a-*' -ErrorAction SilentlyContinue)) {
                Write-Host "leftover profile: $($d.FullName)"
                $left++; $nonState++
            }
        }
    }
    if (Test-Path -LiteralPath $AgentsDir) {
        Write-Host "leftover home: $AgentsDir"
        $left++; $nonState++
    }
    if (Test-Path -LiteralPath $WorkspacesDir) {
        Write-Host "leftover workspace: $WorkspacesDir"
        $left++; $nonState++
    }
    if (Test-Path -LiteralPath $ConfigDir) {
        Write-Host "leftover config: $ConfigDir"
        $left++; $nonState++
    }
    if (Test-Path -LiteralPath $PolicyDir) {
        Write-Host "leftover config: $PolicyDir"
        $left++; $nonState++
    }
    if (Test-Path -LiteralPath $State) {
        Write-Host "leftover state: $State"
        $left++
    }
    if (Test-Path -LiteralPath $ArchiveDir) {
        Write-Host "leftover state: $ArchiveDir"
        $left++
    }
    if ($left -eq 0) { Write-Host 'trellis install: check ok: nothing left' }
    return @{ Left = $left; NonState = $nonState }
}

# R33 user mode: unregister the logon task, stop our processes, remove binaries and browser; -Purge removes the whole folder.
function Uninstall-TrellisUser {
    $what = if ($Purge) { 'remove the user logon task, binaries, browser, config and state' } else { 'remove the user logon task, binaries and browser; keep the state' }
    if (-not $PSCmdlet.ShouldProcess($DataDir, $what)) { return 0 }
    Stop-UserTask
    $bootExe = Join-TrellisPath $Bin 'trellis-boot.exe'
    if (Test-Path -LiteralPath $bootExe) { & $bootExe uninstall --mode user | Out-Host }
    Get-Process trellis-boot, trellisd, chrome-headless-shell -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Remove-TrellisTree $Bin
    Remove-TrellisTree $BrowserDir
    if ($Purge) {
        Remove-TrellisTree $DataDir
        Write-Host 'trellis install: removed the user logon task, binaries, browser, config and state'
    } else {
        Remove-Item -LiteralPath $ConfigFile, $PolicyDir, $LogsDir -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "trellis install: removed the user logon task, binaries and browser; state kept in $State (-Purge removes it)"
    }
    $chk = Test-TrellisClean
    if ($Purge) { if ($chk.Left -gt 0) { return 1 } } elseif ($chk.NonState -gt 0) { return 1 }
    return 0
}

function Uninstall-Trellis {
    if ($Mode -eq 'system' -and -not $WhatIfPreference -and -not (Test-Admin)) { Fail 3 'run as Administrator' }
    if ($Mode -eq 'user') { return Uninstall-TrellisUser }
    $what = if ($Purge) { 'remove the TrellisBoot service, binaries, browser, agent users, config and state' } else { 'remove the TrellisBoot service, binaries, browser and agent users; keep the state' }
    if (-not $PSCmdlet.ShouldProcess($ProgramDataDir, $what)) { return 0 }
    # Uninstall: stop and remove the agent part's task, stop and delete the service (`trellis-boot.exe uninstall`), unregister
    # the old task when present.
    Remove-AgentTask
    Stop-BootService
    $bootExe = Join-TrellisPath $Bin 'trellis-boot.exe'
    if ((Test-Path -LiteralPath $bootExe) -and (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
        & $bootExe uninstall | Out-Host
    }
    if ((Get-Command Get-Service -ErrorAction SilentlyContinue) -and (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
        & sc.exe delete $ServiceName | Out-Null
    }
    Remove-OldBootTask
    Get-Process trellis-boot, trellisd, chrome-headless-shell -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Remove-AgentUsers
    Remove-TrellisTree $TrellisPF
    if ($Purge) {
        Remove-TrellisTree $DataDir
        Remove-AgentVariables
        Write-Host 'trellis install: removed the boot service, the agent part, binaries, browser, agent users, config and state'
    } else {
        $paths = Get-AgentPaths
        Remove-Item -LiteralPath $ConfigFile, $PolicyDir, $LogsDir, $paths.Run, $paths.SlotMjs, $paths.SlotCmd, $paths.UiaTmp -Recurse -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath $ConfigDir -Filter 'core.toml.bak-*' -ErrorAction SilentlyContinue | Remove-Item -Force
        if ((Test-Path -LiteralPath $ConfigDir) -and @(Get-ChildItem -LiteralPath $ConfigDir -Force -ErrorAction SilentlyContinue).Count -eq 0) {
            Remove-Item -LiteralPath $ConfigDir -Force -ErrorAction SilentlyContinue
        }
        Write-Host "trellis install: removed the boot service, the agent part's task and starter, binaries, browser and agent users; state and agent settings kept in $DataDir (-Purge removes it)"
    }
    $chk = Test-TrellisClean
    if ($Purge) { if ($chk.Left -gt 0) { return 1 } } elseif ($chk.NonState -gt 0) { return 1 }
    return 0
}

# Dot-sourced (the test) only defines the functions.
if ($MyInvocation.InvocationName -ne '.') {
    try {
        if ($Purge -and -not $Uninstall) { Fail 2 '-Purge goes with -Uninstall' }
        if ($Overlord -and ($Uninstall -or $Check)) { Fail 2 '-Overlord is an install switch' }
        if ($Check -and ($Uninstall -or $JoinArg -ne '')) { Fail 2 '-Check takes no -Uninstall or join argument' }
        if ($Check) {
            $chk = Test-TrellisClean
            $code = if ($chk.Left -eq 0) { 0 } else { 1 }
        } elseif ($Uninstall) {
            $code = @(Uninstall-Trellis)[-1]
        } else {
            $code = @(Install-Trellis)[-1]
        }
        exit ([int]$code)
    } catch {
        $m = $_.Exception.Message
        if ($m -match '(?s)^E(\d+): (.*)$') {
            [Console]::Error.WriteLine("trellis install: $($Matches[2])")
            exit ([int]$Matches[1])
        }
        [Console]::Error.WriteLine("trellis install: $m")
        exit 6
    }
}
