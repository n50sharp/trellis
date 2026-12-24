<#
Trellis minion installer for Windows (Windows PowerShell 5.1 and pwsh 7). R33: installs for YOUR user by default, no
Administrator and no UAC prompt (-Mode user); -Mode system is today's install (service TrellisBoot as LocalSystem,
agent accounts: isolation) and needs an Administrator. T080, spec 007:
design decisions 4 (where the line comes from), 5 (join argument), 15 (packaging); scenario 2; story E24-S01;
docs/spec/03-architecture.md 6.1 (Minion join).
v1.5.0 the agent part and the upgrade of an existing machine: docs/v1.5.0/ax0-installed-folder-and-installer.md 4.3 and 4.5.
v1.5.0 ax31: a group on a plain local network, without Tailscale: docs/v1.5.0/ax20-tailscale-optional.md D6 (words: ax20-screens.html 1 to 3).
v1.5.0 ax36: a system install lets only SYSTEM and Administrators put files where the service and the agent part read them.

Usage:
  install.ps1 <join-arg>                  install for your user (no admin; from an Administrator prompt with no -Mode: the system install)
  install.ps1 -Mode system <join-arg>     the Administrator install (service TrellisBoot as LocalSystem, per-agent accounts)
  install.ps1 -From <dir> <join-arg>      same, from an offline bundle dir (SHA256SUMS and files); same checks
  install.ps1 -From <dir>                 upgrade a machine that has joined: its pin, invite, key file and settings stay as they are
  install.ps1 -Overlord -From <dir> [-Network tailscale|local] [-Address <ip>]
                                          the main machine of a group. A new one without -Network: a person is asked how the machines
                                          connect; with nobody to ask it is Tailscale. -Address: which address of this machine the
                                          others use, when it has several on private networks. An upgrade asks nothing.
  install.ps1 -Uninstall [-Purge]         remove the TrellisBoot service, the agent part's task (and an old boot task), binaries, browser, agent users/homes,
                                          and the firewall rules and the trusted certificate of a local network; -Purge removes state
  install.ps1 -Check                      exit 0 when no service, binary, user, firewall rule, certificate or state is left and no data folder is open to
                                          ordinary users, else 1
  install.ps1 -CoreOnly <join-arg>        install without the agent part
  install.ps1 -DesktopUser <name> ...     who sits at the screen: desktop control runs for this user (default: who runs the installer)
  -WhatIf                                 parse the argument and check every checksum; change nothing

The agent part: a system install needs it and stops with a plain error when it cannot be installed. An install for one
user never has it (it takes an Administrator to put in). The task TrellisAux runs it from the start of Windows: it runs
%ProgramData%\Trellis\aux-run.cmd, which asks the core for the folder of the active agent part each time it starts.
An upgrade changes only the lines of aux-run.cmd that name the old folder, removes a kept core older than 1.5.0 and renames
%ProgramData%\Trellis\aux to auxiliary. After an error the service and the task are started again.

A main machine on a local network needs the system install. It gets two inbound firewall rules, "Kheira pages" (TCP 4443) and
"Kheira machines" (TCP 4222), for private and domain networks and for callers from its own network range only, and trusts Kheira's own
certificate (core\lan\ca.crt, put into the machine's trusted roots). -Uninstall removes both, -Check names what is left. Whether Windows
calls a network public or private is never changed. The installer offers IPv4 addresses only.

<join-arg> is t7.<base64url(JSON)> printed by `trellisd node invite --os windows`, JSON keys:
  v (1), get_url, overlord_host, overlord_node_key, realm_id, realm_pub, epoch, sums_sha256, invite, authkey, os;
  for a group on a local network also net ("local") and overlord_addr (the main machine's address), and authkey may be empty.
Trust: the pasted line pins the SHA-256 of this script; the join argument pins the SHA-256 of SHA256SUMS, which
pins windows-amd64/trellisd.exe, windows-amd64/trellis-boot.exe and policy/*. With -Overlord, and in an upgrade without a
join line, the SHA256SUMS in the -From folder is trusted as it is. Nothing outside a private temp dir is written before every
check passes. The auth key and the invite are never printed.

User mode layout (default): everything under %LOCALAPPDATA%\Trellis (bin, core, config, policy, logs); a per-user scheduled
task "TrellisBoot-User" (At log on, least privilege, restart on failure) runs trellis-boot as you; it starts when you log in.
It refuses (exit 3) while a system install (service TrellisBoot) is running. trellis-boot swaps and rolls back trellisd in
that folder by rename-and-restart, as in system mode.

System mode layout: binaries in C:\Program Files\Trellis\bin; state in %ProgramData%\Trellis\core with the vault DACL
(protected, SYSTEM and Administrators only, inherited); config %ProgramData%\Trellis\config\core.toml; policy
%ProgramData%\Trellis\policy. In %ProgramData%\Trellis itself and in every folder that only the service, the agent part
or an Administrator writes, Users may read and run and no more; the agents' homes and workspaces and the desktop user's
uiatmp keep their own rights. To edit a settings file there by hand, start the editor as Administrator. The Windows service
TrellisBoot (LocalSystem, automatic start, restart without limit; registered by `trellis-boot.exe install`) runs trellis-boot. The binaries sit at the same path on every install and upgrade: an
upgrade stops the service, swaps the files in place and starts it again. A boot task left by sprint 7-11 is
stopped and unregistered first (migration); state and pin are untouched.

Exit codes (same as install.sh):
  0  joined (link up), uninstall done, -Check found nothing left, or -WhatIf checks passed
  1  -Check (or -Uninstall -Purge) found leftovers
  2  usage: bad, missing or unknown-version join argument; a switch that does not fit, or that would change the kind of a group
  3  environment: not Administrator (-Mode system, or a main machine on a local network), a system install is running (user mode),
     not Windows, unsupported architecture; local network: no private address, a Public network, port 4443 or 4222 taken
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
    [string]$DesktopUser = '',
    [string]$Network = '',   # main machine: tailscale or local. Assert-NetworkSwitches checks it (a ValidateSet would exit with 1)
    [string]$Address = ''    # main machine on a local network: the address of this machine that the others use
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
$RetryS = 10
$NewFolderVersion = '1.5.0'    # the first core that knows the new folder of the agent part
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
$PinFile = Join-TrellisPath $Fleetd 'pin.json'
$AgentsDir = Join-TrellisPath $DataDir 'agents'
$WorkspacesDir = Join-TrellisPath $DataDir 'ws'
$ArchiveDir = Join-TrellisPath $DataDir 'archive'
$LogsDir = Join-TrellisPath $DataDir 'logs'
$ConfigFile = Join-TrellisPath $ConfigDir 'core.toml'
$Utf8 = New-Object System.Text.UTF8Encoding $false
$Latin1 = [System.Text.Encoding]::GetEncoding(28591)   # one character for each byte: what is read is written back unchanged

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
        'sums_sha256', 'invite', 'authkey', 'os', 'net', 'overlord_addr') {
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
    if ($j.net -ceq 'local') {   # no auth key there; the machine must know the address instead
        $rules.Remove('authkey')
        $rules.get_url = '^https?://([A-Za-z0-9._-]+|\[[0-9a-f:.]+\])(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$'   # an IPv6 address comes in brackets
        $ip = $null
        if ($j.overlord_addr -notmatch '^(\d+\.\d+\.\d+\.\d+|[0-9a-f]*:[0-9a-f:.]+)$' -or -not [System.Net.IPAddress]::TryParse($j.overlord_addr, [ref]$ip)) { Fail 2 'join argument: bad overlord_addr' }
    } elseif ($j.net -ne '') { Fail 2 'join argument: bad net' }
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
    [System.IO.File]::Delete($tmp)   # one that another account put there would keep its owner and rights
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

function Test-TomlTable([string]$Text, [string]$Table) { return $Text -match ('(?m)^[ \t]*\[' + [regex]::Escape($Table) + '\][ \t]*(#.*)?\r?$') }

# The text behind "<key> =" in a table, as it stands there; '' when it is not there. Like the core: one line for each key.
function Get-TomlValue([string]$Text, [string]$Table, [string]$Key) {
    $inTable = $false
    foreach ($line in ($Text -split "`r?`n")) {
        if ($line -match '^\s*\[') { $inTable = Test-TomlTable $line $Table }
        elseif ($inTable -and $line -match ('^\s*' + [regex]::Escape($Key) + '\s*=\s*(.*)$')) { return $Matches[1] }
    }
    return ''
}

# Set-TomlKeys: a table that is there gets new values for these keys only; every other line stays byte for byte.
function Set-TomlKeys([string]$Existing, [string]$Table, [System.Collections.IDictionary]$Values) {
    $parts = [regex]::Split($Existing, '(\r?\n)')   # line, line end, line, line end, ...
    $end = if ($parts.Count -gt 1) { $parts[1] } else { "`n" }
    $left = New-Object System.Collections.Generic.List[string]
    foreach ($k in $Values.Keys) { $left.Add($k) }
    $header = -1; $inTable = $false
    for ($i = 0; $i -lt $parts.Count; $i += 2) {
        if ($parts[$i] -match '^\s*\[') { $inTable = Test-TomlTable $parts[$i] $Table; if ($inTable) { $header = $i } }
        elseif ($inTable -and $parts[$i] -match '^\s*([A-Za-z0-9_-]+)\s*=' -and $left.Remove($Matches[1])) { $parts[$i] = "$($Matches[1]) = $($Values[$Matches[1]])" }
    }
    foreach ($k in $left) { $parts[$header] += "$end$k = $($Values[$k])" }
    return -join $parts
}

# Get-FleetConfig: the [fleet] table replaced, other tables of an existing core.toml kept.
function Get-FleetConfig([string]$Existing, [string]$AuthKeyFile) {
    $escaped = $AuthKeyFile.Replace('\', '\\')
    return Set-TomlTable $Existing 'fleet' @('enabled = true', "authkey_file = `"$escaped`"")
}

# Set-PaneConfig: the [pane] table replaced with enabled = true and the pinned browser path/hash. -KeepOther (an upgrade): in a
# [pane] table that is there only the path and the hash change.
function Set-PaneConfig([string]$Existing, [string]$ChromiumPath, [string]$ChromiumSha256, [switch]$KeepOther) {
    $escaped = $ChromiumPath.Replace('\', '\\')
    $sha = $ChromiumSha256.ToLowerInvariant()
    if ($KeepOther -and (Test-TomlTable $Existing 'pane')) {
        return Set-TomlKeys $Existing 'pane' ([ordered]@{ chromium_path = "`"$escaped`""; chromium_sha256 = "`"$sha`"" })
    }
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

# --- the rights of the data folder (system install) ---
# C:\ProgramData lets every user add files, and the folders below it inherit that. The service and the agent part run as SYSTEM
# out of the data folder, so only SYSTEM, Administrators and TrustedInstaller may write there or own what is in it.
$TrustedSids = 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
$WriteRights = 0x500D0156   # add or change, delete, change the rights or the owner; also in the generic form

# What a folder must get, from what it has. Sddl '' = its rights stay. $Writers: the accounts that may write it too.
function Get-WantedRights([string]$Owner, [object[]]$Aces, [string[]]$Writers) {
    $open = $false; $deny = ''; $keep = ''
    foreach ($a in $Aces) {
        $writes = -not $a.Deny -and ($a.Mask -band $WriteRights) -and $TrustedSids -notcontains $a.Sid -and $Writers -notcontains $a.Sid
        # CREATOR OWNER and OWNER RIGHTS give nothing to anybody who cannot already add a file or does not own one.
        if ($writes -and $a.Sid -notin 'S-1-3-0', 'S-1-3-4') { $open = $true }
        $text = "($(if ($a.Deny) { 'D' } else { 'A' });$($a.Flags);0x$('{0:x}' -f $a.Mask);;;$($a.Sid))"
        if ($a.Deny) { if ($TrustedSids -notcontains $a.Sid) { $deny += $text } }   # a planted one would lock out the installer
        elseif (-not $writes -and $a.Sid -notin 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-32-545') { $keep += $text }
    }
    $sddl = if ($open) { "D:PAI$deny(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)$keep" } else { '' }
    return @{ SetOwner = $TrustedSids -notcontains $Owner; Sddl = $sddl }
}

# Not Get-Acl: Windows PowerShell started from pwsh cannot load it. A link answers with its own rights, not its target's.
function Get-PathSecurity([string]$Path) {
    $item = if ([System.IO.Directory]::Exists($Path)) { New-Object System.IO.DirectoryInfo $Path } else { New-Object System.IO.FileInfo $Path }
    if ($item.PSObject.Methods['GetAccessControl']) { return $item.GetAccessControl() }   # Windows PowerShell 5.1
    return [System.IO.FileSystemAclExtensions]::GetAccessControl($item)
}

function Get-PathOwner([string]$Path) { return (Get-PathSecurity $Path).GetOwner([Security.Principal.SecurityIdentifier]).Value }

function Read-Rights([string]$Path) {
    $security = Get-PathSecurity $Path
    $aces = foreach ($r in $security.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        $flags = ''
        if ($r.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) { $flags += 'OI' }
        if ($r.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ContainerInherit) { $flags += 'CI' }
        if ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::NoPropagateInherit) { $flags += 'NP' }
        if ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { $flags += 'IO' }
        @{ Sid = $r.IdentityReference.Value; Mask = [int]$r.FileSystemRights; Deny = [string]$r.AccessControlType -eq 'Deny'; Flags = $flags; Inherited = $r.IsInherited }
    }
    return @{ Owner = $security.GetOwner([Security.Principal.SecurityIdentifier]).Value; Aces = @($aces) }
}

function Set-FolderOwner([string]$Path) {
    & icacls.exe $Path /setowner '*S-1-5-32-544' /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "cannot make the Administrators the owner of $Path" }
}

# Windows hands the new rights on to everything in the folder that inherits.
function Set-FolderRights([string]$Path, [string]$Sddl) {
    $item = New-Object System.IO.DirectoryInfo $Path
    $security = New-Object System.Security.AccessControl.DirectorySecurity
    $security.SetSecurityDescriptorSddlForm($Sddl, 'Access')
    if ($item.PSObject.Methods['SetAccessControl']) { $item.SetAccessControl($security) }
    else { [System.IO.FileSystemAclExtensions]::SetAccessControl($item, $security) }
}

# Who else may write a folder: in uiatmp the desktop user; when this run names none, the single accounts that have it already.
function Get-FolderWriters([string]$Name, [object[]]$Aces, [string]$DesktopSid) {
    if ($Name -ne 'uiatmp') { return @() }
    if ($DesktopSid -ne '') { return @($DesktopSid) }
    return @($Aces | Where-Object { -not $_.Inherited -and $_.Sid -match '^S-1-(5-21|12-1)-' } | ForEach-Object { $_.Sid })
}

function Get-ShortPath([string]$Path) { return $Path -replace '^\\\\\?\\', '' }

# The data folder, or where it points when an Administrator made it a link (Assert-NoUserLinks refuses other links).
function Get-DataRoot {
    $top = Get-Item -LiteralPath $DataDir -Force
    if ($top.LinkType) { return Get-LongPath (@($top.Target)[0]) }
    return Get-LongPath $DataDir
}

# The data folder and all below it, each folder before what is in it. $Visit gets the path, the name below the data folder and
# whether it is a folder and a link; $false from it ends the walk there. Links are not followed. Of the folders an agent account
# or the desktop user writes in (agents, ws, uiatmp) only the folder itself is given.
function Step-DataTree([string]$Path, [string]$Name, [scriptblock]$Visit) {
    try {
        $attributes = [System.IO.File]::GetAttributes($Path)
        $folder = [bool]($attributes -band [System.IO.FileAttributes]::Directory)
        $link = $Name -ne '' -and [bool]($attributes -band [System.IO.FileAttributes]::ReparsePoint)
        $on = & $Visit $Path $Name $folder $link
    } catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException], [System.InvalidOperationException] {
        if ([System.IO.File]::Exists($Path) -or [System.IO.Directory]::Exists($Path)) { throw }
        return   # a temporary file that went away (5.1 says InvalidOperation when its folder went with it)
    }
    if (-not $on -or -not $folder -or $link -or $Name -in 'agents', 'ws', 'uiatmp') { return }
    foreach ($child in [System.IO.Directory]::GetFileSystemEntries($Path)) {
        $below = [System.IO.Path]::GetFileName($child)
        if ($Name -ne '') { $below = "$Name\$below" }
        Step-DataTree $child $below $Visit
    }
}

# A link that an ordinary user made would send the service, the agent part and this installer into a folder of that user.
function Assert-NoUserLinks {
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT -or -not [System.IO.Directory]::Exists($DataDir)) { return }
    $places = @($DataDir) + @([System.IO.Directory]::GetFileSystemEntries((Get-LongPath $DataDir))) + @(Join-TrellisPath (Get-LongPath $DataDir) 'auxconf\agents')
    foreach ($p in $places) {
        try { $attributes = [System.IO.File]::GetAttributes($p) }
        catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException] { continue }
        if (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -and $TrustedSids -notcontains (Get-PathOwner $p)) {
            Fail 6 "$(Get-ShortPath $p) is a link to another place that an ordinary account made; nothing was changed. Remove the link (not what it points to) and run the installer again"
        }
    }
}

# The step of a system install, before anything is written below the data folder: folders that ordinary users can write are
# closed and given to the Administrators; a file that another account owns is named. Nothing is deleted.
function Protect-DataFolder([string]$DesktopUser) {
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { return }
    $foreign = New-Object System.Collections.Generic.List[string]
    try {
        $desktop = if ($DesktopUser -ne '') { (New-Object Security.Principal.NTAccount($DesktopUser)).Translate([Security.Principal.SecurityIdentifier]).Value } else { '' }
        [void][System.IO.Directory]::CreateDirectory($DataDir)
        Step-DataTree (Get-DataRoot) '' {
            param($Path, $Name, $Folder, $Link)
            if ($Folder -and -not $Link) {
                $have = Read-Rights $Path
                $want = Get-WantedRights $have.Owner $have.Aces (Get-FolderWriters $Name $have.Aces $desktop)
                if ($want.SetOwner) { Set-FolderOwner $Path }
                if ($want.Sddl -ne '') { Set-FolderRights $Path $want.Sddl }
            } elseif ($TrustedSids -notcontains (Get-PathOwner $Path)) { $foreign.Add((Get-ShortPath $Path)) }
            return $true
        }
    } catch { Fail 6 "cannot set the rights of ${DataDir}: $($_.Exception.Message). Run the installer again." }
    Write-Host "trellis install: only SYSTEM and Administrators can change files in $DataDir now. To edit the settings by hand, start the editor as Administrator."
    if ($foreign.Count -gt 0) {
        Write-Host "trellis install: WARNING: not owned by SYSTEM, Administrators or TrustedInstaller, so another account can still change them: $($foreign -join ', '). Kheira may read them: check each one and delete what you did not put there. Nothing was deleted."
    }
}

# For -Check: the top folders that an ordinary user can write to. A folder this account may not read is closed to ordinary users.
function Get-OpenFolders {
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT -or -not [System.IO.Directory]::Exists($DataDir)) { return }
    $found = New-Object System.Collections.Generic.List[string]
    Step-DataTree (Get-DataRoot) '' {
        param($Path, $Name, $Folder, $Link)
        if (-not $Folder -or $Link) { return $false }
        try { $have = Read-Rights $Path } catch [System.UnauthorizedAccessException] { return $false }
        $want = Get-WantedRights $have.Owner $have.Aces (Get-FolderWriters $Name $have.Aces '')
        if ($want.Sddl -ne '' -or $want.SetOwner) { $found.Add((Get-ShortPath $Path)); return $false }
        try { [void][System.IO.Directory]::GetFileSystemEntries($Path) } catch [System.UnauthorizedAccessException] { return $false }
        return $true
    }
    return $found
}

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

# Get-AgentPartPlan: what is on disk in, the ordered steps of Install-AgentPart out. Settings and task that are there stay as
# they are and a starter that is there is converted; the rest is made or renewed on every run. A starter without the task was not
# put there by an installer (any user may create files in ProgramData, and the task runs it as SYSTEM), so it is written again.
# The order is the one of ax0 4.3 (what a power cut leaves): the starter knows both folders, and no core that knows only the old
# one is left, before the folder is renamed.
function Get-AgentPartPlan([hashtable]$Disk) {
    $keep = $Disk.Starter -and $Disk.Task
    'slot-file'
    if ($keep) { 'convert-starter' }
    'kept-core'; 'folder'
    if ($Disk.Stage) { 'stage' }
    'owner-keys'; 'node'; 'folders'; 'account'
    if (-not $Disk.Settings) { 'settings' }
    'variables'; 'rights'
    if (-not $keep) { 'starter' }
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

# Convert-Starter: the text of an aux-run.cmd from before 1.5.0 in, version 2 out. The line that runs aux-slot.mjs gets the
# question to the core in front of it, <Data>\aux\%SLOT% becomes %SLOTDIR%, and the marker line is added; every other line stays.
# Known are the file docs/install/windows-agent-part.ps1 wrote in v1.4.7 and the hand-made one (ax0 E7), each with any 'rem' lines
# and 'set' lines of the owner. Another file is refused: a line not understood here could still need the old folder.
function Convert-Starter([string]$Text, [string]$BinDir, [string]$Data) {
    if ($Text -match '(?im)^rem kheira-starter 2[ \t]*\r?$') { return $Text }
    $old = "$Data\aux\%SLOT%"
    $main = 'node_modules\@trellis\aux-node\src\main.js'
    $ask = "`"$BinDir\node.exe`" `"$Data\aux-slot.mjs`" > `"$Data\aux-slot.cmd`""
    $call = "call `"$Data\aux-slot.cmd`""
    $node = "`"$BinDir\node.exe`" "
    $documented = '@echo off', ':loop', $ask, $call, "$node`"$old\$main`"", 'ping -n 4 127.0.0.1 >nul', 'goto loop'
    $handMade = '@echo off', ':loop', 'set SLOT=a', $ask, $call, "set MAIN=$old\packages\aux-node\src\main.ts",
        "if exist `"$old\$main`" set MAIN=$old\$main", "$node`"%MAIN%`"", 'ping -n 4 127.0.0.1 >nul', 'goto loop'
    $namesOld = '\\aux(\\|"|\s|$)'
    $runs = '^(' + [regex]::Escape($node) + '"(?:%MAIN%|[^"]*\\main\.js)")( --[^&|]*(?: 2>&1)?)$'

    $parts = [regex]::Split($Text, '(\r?\n)')   # line, line end, line, line end, ...
    $code = New-Object System.Collections.Generic.List[string]
    $askAt = 0
    for ($i = 0; $i -lt $parts.Count; $i += 2) {
        $line = $parts[$i].TrimEnd()
        if ($line -eq '' -or $line -match '^rem(\s|$)') { continue }
        if ($line -match '^set [^&|<>]*$' -and $line -notmatch '^set\s+"?(SLOT|SLOTDIR|MAIN)\s*=' -and $line -notmatch $namesOld) { continue }
        # The arguments of the agent part are the owner's too; only the program and the file it runs must be known.
        if ($line -match $runs) { $program = $Matches[1]; if ($Matches[2] -notmatch $namesOld) { $line = $program } }
        if ($line -eq $ask) { $askAt = $i }
        $code.Add($line)
    }
    $got = $code -join "`n"
    if ($got -ne ($documented -join "`n") -and $got -ne ($handMade -join "`n")) {
        Fail 6 "$Data\aux-run.cmd starts the agent part in a way this installer does not know; nothing was changed. Rename that file and run the installer again: it writes a new one, and you can put your own lines back into it. -CoreOnly installs without the agent part."
    }
    $end = $parts[1]
    $parts[$askAt] = "`"$BinDir\trellisd.exe`" ctl slot-dir --cmd > `"$Data\aux-slot.cmd`" 2>nul${end}if errorlevel 1 $($parts[$askAt])"
    for ($i = 0; $i -lt $parts.Count; $i += 2) { $parts[$i] = [regex]::Replace($parts[$i], [regex]::Escape($old), '%SLOTDIR%', 'IgnoreCase') }
    $first = 0
    while ($parts[$first].TrimEnd() -ne '@echo off') { $first += 2 }
    $parts[$first] += "${end}rem kheira-starter 2"
    return -join $parts
}

function Read-Starter([string]$Path) { return $Latin1.GetString([System.IO.File]::ReadAllBytes($Path)) }

function Get-StarterUser([string]$Text) {
    if ($Text -match '(?im)^set TRELLIS_UIA_USER=([^\r\n]+)') { return $Utf8.GetString($Latin1.GetBytes($Matches[1])).Trim() }
    return ''
}

function Set-StarterUser([string]$Text, [string]$User) {
    $m = @([regex]::Matches($Text, '(?im)^set TRELLIS_UIA_USER=[^\r\n]*'))
    if ($m.Count -ne 1) { Fail 6 "aux-run.cmd in $DataDir does not have exactly one line 'set TRELLIS_UIA_USER='; nothing was changed. Correct that file, or leave out -DesktopUser" }
    return $Text.Substring(0, $m[0].Index) + 'set TRELLIS_UIA_USER=' + $Latin1.GetString($Utf8.GetBytes($User)) + $Text.Substring($m[0].Index + $m[0].Length)
}

# One step on the disk: the new text is there whole or not at all, and the old file is kept beside it.
function Save-Starter([string]$Path, [string]$Text) {
    if ((Read-Starter $Path) -ceq $Text) { return }
    $bak = "$Path.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
    [System.IO.File]::Delete("$Path.new")
    [System.IO.File]::WriteAllBytes("$Path.new", $Latin1.GetBytes($Text))
    [System.IO.File]::Replace("$Path.new", $Path, $bak)
    Write-Host "trellis install: $Path was changed; the old file is kept as $bak"
}

# "aux" is a reserved name in Windows: the old folder and the files in it need the \\?\ form.
function Get-LongPath([string]$Path) { if ($Path -match '^[A-Za-z]:\\') { return "\\?\$Path" }; return $Path }

# Tries for $RetryS seconds: a program that was just ended can hold a file a little longer. '' = done, else the last error.
function Invoke-Retry([scriptblock]$Do) {
    for ($try = 0; ; $try++) {
        try { [void](& $Do); return '' } catch { if ($try -ge 2 * $RetryS) { return $_.Exception.GetBaseException().Message.TrimEnd('.') } }
        Start-Sleep -Milliseconds 500
    }
}

# What a core file says its version is ('' = no answer). Started without the shell, Windows runs it under any file name.
function Get-CoreVersion([string]$Path) {
    try {
        $info = New-Object System.Diagnostics.ProcessStartInfo $Path, 'version'
        $info.UseShellExecute = $false; $info.CreateNoWindow = $true; $info.RedirectStandardOutput = $true
        $p = [System.Diagnostics.Process]::Start($info)
        $said = $p.StandardOutput.ReadToEndAsync()
        if (-not $p.WaitForExit(10000)) { $p.Kill(); [void]$p.WaitForExit(2000); return '' }
        if ($said.Result -match '^trellisd (\S+) ') { return $Matches[1] }
    } catch { }
    return ''
}

# trellis-boot brings the kept core (trellisd.lkg) back when the new one does not start. One older than 1.5.0 finds no agent part in
# the new folder, so it goes before the folder is renamed. The answer: is no such core left? The file itself is asked, not
# trellisd.lkg.sig.json: an installer run replaces the core but not its signature file, so that can name another version.
function Remove-OldKeptCore {
    $kept = Join-TrellisPath $Bin 'trellisd.lkg'
    if (-not [System.IO.File]::Exists($kept)) { return $true }
    $version = Get-CoreVersion $kept
    try { if ((Compare-TrellisVersion $version $NewFolderVersion) -ge 0) { return $true } } catch { }   # no usable answer counts as older
    $is = if ($version -ne '') { "version $version" } else { 'it names no version' }
    $why = Invoke-Retry { [System.IO.File]::Delete($kept) }
    if ($why -eq '') { Write-Host "trellis install: removed the kept older core $kept ($is): it cannot find the agent part in its new folder"; return $true }
    Write-Host "trellis install: the kept older core $kept ($is) could not be removed ($why), so the folder of the agent part keeps its old name; the next run of the installer tries again"
    return $false
}

function Rename-AgentFolder([string]$From, [string]$To) { [System.IO.Directory]::Move((Get-LongPath $From), (Get-LongPath $To)) }

# The folder of the agent part gets its new name. The core uses the one that holds state.json, the new one first
# (core/internal/release/slots.go, SlotsDir), so a folder that cannot be renamed now stays in use. Nothing is deleted.
function Move-AgentFolder {
    $old = Join-TrellisPath $DataDir 'aux'; $new = Join-TrellisPath $DataDir 'auxiliary'
    if (-not [System.IO.Directory]::Exists((Get-LongPath $old))) { return }
    if ([System.IO.Directory]::Exists($new)) {
        $newInUse = [System.IO.File]::Exists((Join-TrellisPath $new 'state.json')) -or -not [System.IO.File]::Exists((Get-LongPath (Join-TrellisPath $old 'state.json')))
        if ($newInUse) { Write-Host "trellis install: the old folder $old is unused; $new is used" }
        else { Write-Host "trellis install: $new holds no agent part, so the old folder $old stays in use" }
        return
    }
    $why = Invoke-Retry { Rename-AgentFolder $old $new }
    if ($why -eq '') { Write-Host "trellis install: the folder of the agent part is now $new" }
    else { Write-Host "trellis install: $old could not be renamed to $new ($why); Kheira goes on with the old name, and the next run of the installer tries again" }
}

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
    [System.IO.File]::Copy((Get-LongPath (Join-TrellisPath $slot 'node.exe')), $To, $true)   # the slot can sit in the old folder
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
# second writer beside a running serve corrupts its head). A failure ends the installer. owner-keys.json and node.exe are renewed
# on every run, so running the installer again repairs a failed copy. $Starter is the converted text of a starter that is there.
function Install-AgentPart([string[]]$Plan, [string]$Work, [string]$Agent, [string]$User, [string]$Starter) {
    $keys = Join-TrellisPath $Work 'owner-keys.json'
    $paths = Get-AgentPaths
    $mayMove = $true
    try {
        foreach ($step in $Plan) {
            switch ($step) {
                'slot-file' { Write-StarterFile $paths.SlotMjs (Get-SlotFileText $DataDir) }
                'convert-starter' { Save-Starter $paths.Run $Starter }
                'kept-core' { $mayMove = Remove-OldKeptCore }
                'folder' { if ($mayMove) { Move-AgentFolder } }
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
                'starter' {
                    Write-StarterFile $paths.SlotCmd ''   # the starter fills it; made here so that no other user can own it
                    Write-StarterFile $paths.Run (Get-StarterText $Bin $DataDir $User)
                }
                'task' { Register-AgentTask $paths.Run }
                default { throw "unknown step $step" }
            }
        }
    } catch { Fail 6 "the agent part was not installed: $($_.Exception.Message). Run the installer again, or use -CoreOnly to install without the agent part." }
}

# What is there before this run stops it: read before the stop, given to Restart-Stopped after an error.
function Get-StoppedParts([bool]$AgentPart) {
    return @{ Core = (Get-BootServiceState) -ne 'absent'; Agent = $AgentPart -and $null -ne (Get-AgentTask) }
}

# Every error after the stop comes through here: what was there and does not run now is started again, the core first.
function Restart-Stopped([hashtable]$Had) {
    if ($Had.Core -and (Get-BootServiceState) -notmatch 'Running|StartPending') {
        $name = if ($Mode -eq 'user') { "the task $UserTaskName" } else { "the service $ServiceName" }
        try {
            if ($Mode -eq 'user') { Start-ScheduledTask -TaskName $UserTaskName } else { Start-Service -Name $ServiceName }
            Write-Host "trellis install: $name was started again"
        } catch { Write-Host "trellis install: $name did not start again: $($_.Exception.Message)" }
    }
    if ($Had.Agent -and [string](Get-AgentTask).State -ne 'Running') {
        try { Start-ScheduledTask -TaskName $AuxTaskName; Write-Host "trellis install: the task $AuxTaskName was started again" }
        catch { Write-Host "trellis install: the task $AuxTaskName did not start again: $($_.Exception.Message)" }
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

# --- a group on a local network (docs/v1.5.0/ax20-tailscale-optional.md D6) ---
$PagesRule = 'Kheira pages'; $MachinesRule = 'Kheira machines'   # the names of the firewall rules; -Uninstall finds them by name

# The kind of the group this machine is in: 'tailscale', 'local' or '' (in none). An uninstall that keeps the state removes core.toml:
# then the state says it (link.key is made by core/internal/lannet, the folder tailnet by the Tailscale node).
function Get-GroupKind {
    try {
        $text = if ([System.IO.File]::Exists($ConfigFile)) { [System.IO.File]::ReadAllText($ConfigFile) } else { '' }
        if ((Get-TomlValue $text 'fleet' 'enabled') -match '^true\b') {
            if ((Get-TomlValue $text 'fleet' 'network') -match '^["'']local["'']') { return 'local' }
            return 'tailscale'
        }
        $pinned = if ([System.IO.File]::Exists($PinFile)) { [System.IO.File]::ReadAllText($PinFile) } else { '' }
        if ($pinned -match '"overlord_node_key"\s*:\s*"lan:' -or [System.IO.File]::Exists([System.IO.Path]::Combine($State, 'lan', 'link.key'))) { return 'local' }
        if ($pinned -ne '' -or [System.IO.Directory]::Exists((Join-TrellisPath $State 'tailnet'))) { return 'tailscale' }
    } catch [System.UnauthorizedAccessException] { }   # not an Administrator: Assert-CanInstall says so
    return ''
}

# The ranges in core.toml: an owner may have added one by hand.
function Get-LocalRanges {
    if (-not [System.IO.File]::Exists($ConfigFile)) { return }
    $value = (Get-TomlValue ([System.IO.File]::ReadAllText($ConfigFile)) 'fleet' 'local_subnets') -replace '\].*$', ''
    foreach ($m in [regex]::Matches($value, '["'']([^"'']+)["'']')) { $m.Groups[1].Value }
}

# The network range of an address when all of it is private (10/8, 172.16/12, 192.168/16), else ''.
function Get-PrivateNetwork([string]$Address, [int]$Prefix) {
    $b = [System.Net.IPAddress]::Parse($Address).GetAddressBytes()
    $private = ($b[0] -eq 10 -and $Prefix -ge 8) -or ($b[0] -eq 172 -and ($b[1] -band 0xF0) -eq 16 -and $Prefix -ge 12) -or
        ($b[0] -eq 192 -and $b[1] -eq 168 -and $Prefix -ge 16)
    if (-not $private) { return '' }
    $net = for ($i = 0; $i -lt 4; $i++) {
        $bits = [math]::Max(0, [math]::Min(8, $Prefix - 8 * $i))
        $b[$i] -band (0xFF -shl (8 - $bits))
    }
    return ($net -join '.') + "/$Prefix"
}

# The machine's name in its group, as MachineName in core/internal/lannet/lannet.go makes it.
function ConvertTo-MachineName([string]$HostName) {
    $name = $HostName.Split('.')[0].ToLowerInvariant() -creplace '[^a-z0-9]', '-'
    return $name.Substring(0, [math]::Min(63, $name.Length))
}

function Get-ThisHostName { return [System.Net.Dns]::GetHostName() }   # not COMPUTERNAME, which ends after 15 characters

# What a main machine on a local network gets, in this order.
function Get-LocalNetworkSteps([string[]]$Subnets) {
    @{ Do = 'config'; Subnets = $Subnets }
    @{ Do = 'firewall'; Rules = @(@{ Name = $PagesRule; Port = 4443; From = $Subnets }, @{ Name = $MachinesRule; Port = 4222; From = $Subnets }) }
    @{ Do = 'certificate'; File = [System.IO.Path]::Combine($State, 'lan', 'ca.crt') }
}

# What -Uninstall takes away and -Check looks for. By name: after -Purge no file tells which certificate it was.
function Get-LocalRemovalPlan([string]$HostName) {
    @{ Do = 'rule'; Name = $PagesRule }
    @{ Do = 'rule'; Name = $MachinesRule }
    @{ Do = 'certificate'; Name = "Kheira ($(ConvertTo-MachineName $HostName))" }
}

function New-Stop([int]$Code, [string[]]$Lines) { return @{ Do = 'stop'; Code = $Code; Say = $Lines -join "`n" } }

# Only an Administrator can add firewall rules and a trusted certificate, and only in a system install are the owner's files out of
# the agents' reach. Nothing = it can go on.
function Get-SystemInstallStop([bool]$Admin, [string]$Mode) {
    if (-not $Admin) {
        return New-Stop 3 @('a main machine on a local network needs an Administrator', 'window. Nothing was installed.'
            '  Close this window. Press Start, type PowerShell, choose', '  "Run as administrator", and run the installer again.')
    }
    if ($Mode -ne 'system') { return New-Stop 2 @('a main machine on a local network needs the system install.', 'Nothing was installed. Run the installer again without -Mode user.') }
}

# Get-LocalNetworkPlan: what was found in, ordered steps out; it reads and changes nothing. One step 'stop' (Code, Say), one step
# 'ask' (Addresses: call it again with the Address that was chosen), or 'use' and the steps of Get-LocalNetworkSteps.
function Get-LocalNetworkPlan([hashtable]$Found) {
    $stop = Get-SystemInstallStop $Found.Admin $Found.Mode
    if ($stop) { return $stop }
    $all = @($Found.Addresses | Where-Object { $_ })
    $private = @($all | Where-Object { (Get-PrivateNetwork $_.Address $_.Prefix) -ne '' })
    if ($private.Count -eq 0) {
        $only = if ($all.Count -gt 0) { "only $(@($all | ForEach-Object { $_.Address }) -join ', ')" } else { 'none' }
        return New-Stop 3 @('this machine has no address on a private network', "(found $only). Nothing was installed."
            '  A group on a local network must never be open to the internet.', '  Choose Tailscale instead, or connect this machine to your own network.')
    }
    $list = @($private | ForEach-Object { "    $($_.Address)   $($_.Adapter)" })
    if ($Found.Address -ne '') {
        $use = $private | Where-Object { $_.Address -eq $Found.Address } | Select-Object -First 1
        if (-not $use) { return New-Stop 2 (@("this machine has no address $($Found.Address) on a private network.", 'Nothing was installed. It has:') + $list) }
    } elseif ($private.Count -eq 1) { $use = $private[0] }
    elseif ($Found.CanAsk) { return @{ Do = 'ask'; Addresses = $private } }
    else {
        return New-Stop 2 (@("this machine has $($private.Count) addresses on a private network", 'and there is nobody to ask. Nothing was installed.') + $list +
            @('  Choose the one that your other machines use with  -Address <address>'))
    }
    if ($use.Category -eq 'Public') {
        return New-Stop 3 @("Windows treats this network ($($use.Adapter) `"$($use.Network)`") as Public,", 'so other devices cannot reach Kheira here. Nothing was installed.'
            '  If this is your home or office network, mark it as private:', "    Settings > Network & internet > $($use.Adapter) > $($use.Network) > Private network"
            '  then run the installer again. Kheira never changes this setting itself.')
    }
    $taken = $Found.TakenPorts | Select-Object -First 1
    if ($taken) {
        $by = if ($taken.Program -ne '') { @('another program', "($($taken.Program)). Nothing was installed.") } else { @('another program.', 'Nothing was installed.') }
        return New-Stop 3 @("port $($taken.Port) on this machine is used by $($by[0])", $by[1]
            '  Kheira needs ports 4443 and 4222. Stop that program, then run the', '  installer again.')
    }
    $range = Get-PrivateNetwork $use.Address $use.Prefix
    @{ Do = 'use'; Address = $use.Address; Adapter = $use.Adapter; Network = $range }
    Get-LocalNetworkSteps @($range)
}

# Who holds a port: nothing when it is free. Binding also finds a port that Windows keeps for itself; without a Listen the
# firewall of Windows asks nothing.
function Get-PortUser([int]$Port) {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        $held = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($held) {
            $name = [string](Get-Process -Id $held.OwningProcess -ErrorAction SilentlyContinue).ProcessName
            if ($name -ne '' -and $held.OwningProcess -ne 4) { $name += '.exe' }   # 4 is Windows itself (System)
            return @{ Port = $Port; Program = $name }
        }
    }
    $s = New-Object System.Net.Sockets.Socket([System.Net.Sockets.AddressFamily]::InterNetwork, [System.Net.Sockets.SocketType]::Stream, [System.Net.Sockets.ProtocolType]::Tcp)
    try { $s.ExclusiveAddressUse = $true; $s.Bind((New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, $Port))) }
    catch { return @{ Port = $Port; Program = '' } }
    finally { $s.Close() }
}

# The addresses of this machine, those with a way out first (Enter takes the first), and who holds the two ports.
function Get-LocalNetworkFacts {
    $out = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | ForEach-Object { $_.InterfaceIndex })
    $have = @(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' } |
        Sort-Object { $out -notcontains $_.InterfaceIndex }, InterfaceIndex)
    $list = foreach ($a in $have) {
        $p = Get-NetConnectionProfile -InterfaceIndex $a.InterfaceIndex -ErrorAction SilentlyContinue | Select-Object -First 1
        @{ Address = [string]$a.IPAddress; Prefix = [int]$a.PrefixLength; Adapter = [string]$a.InterfaceAlias; Network = [string]$p.Name; Category = [string]$p.NetworkCategory }
    }
    return @{ Addresses = @($list); TakenPorts = @(foreach ($port in 4443, 4222) { Get-PortUser $port }) }
}

# Is there a person at this window? A script that waits for an answer nobody gives would hang.
function Test-CanAsk {
    if ([System.Console]::IsInputRedirected -or -not [System.Environment]::UserInteractive) { return $false }
    return @([System.Environment]::GetCommandLineArgs() -match '^[-/]+noni').Count -eq 0
}

# Screens 1a and 1c: how the machines of a new group connect.
function Read-GroupKind {
    if (-not (Test-CanAsk)) {
        Write-Host "trellis install: no -Network given and nobody to ask: using Tailscale, as before`n(a script chooses with  -Network local  or  -Network tailscale )"
        return 'tailscale'
    }
    Write-Host (@('', 'How will your machines reach this main machine?', ''
            '  1  Tailscale       Machines can be anywhere. Needs a Tailscale account.'
            '  2  Local network   Machines in the same home or office network.'
            '                     No account. Machines talk to each other only on'
            '                     your own network.', '') -join "`n")
    while ($true) {
        $answer = ([string](Read-Host 'Type 1 or 2 and press Enter [1]')).Trim()
        if ($answer -in '', '1') { return 'tailscale' }
        if ($answer -eq '2') { return 'local' }
    }
}

function Read-LocalAddress([object[]]$Addresses) {
    Write-Host "`nThis machine has $($Addresses.Count) addresses on a private network:`n"
    $width = ($Addresses | ForEach-Object { $_.Address.Length } | Measure-Object -Maximum).Maximum + 3
    for ($i = 0; $i -lt $Addresses.Count; $i++) { Write-Host "  $($i + 1)  $($Addresses[$i].Address.PadRight($width))$($Addresses[$i].Adapter)" }
    Write-Host ''
    while ($true) {
        $answer = ([string](Read-Host 'Which one do your other machines use? [1]')).Trim()
        if ($answer -eq '') { $answer = '1' }
        if ($answer -match '^[1-9]\d?$' -and [int]$answer -le $Addresses.Count) { return $Addresses[[int]$answer - 1].Address }
    }
}

# The steps of a new main machine on a local network, or the stop. Nothing on the machine is changed.
function Resolve-LocalNetwork {
    $found = Get-LocalNetworkFacts
    $found.Admin = Test-Admin; $found.Mode = $Mode; $found.Address = $Address; $found.CanAsk = Test-CanAsk
    $plan = @(Get-LocalNetworkPlan $found)
    $asked = $plan[0].Do -eq 'ask'
    if ($asked) { $found.Address = Read-LocalAddress $plan[0].Addresses; $plan = @(Get-LocalNetworkPlan $found) }
    if ($plan[0].Do -eq 'stop') { Fail $plan[0].Code $plan[0].Say }
    if (-not $asked) { Write-Host "trellis install: using $($plan[0].Address) ($($plan[0].Adapter)), network $($plan[0].Network)" }
    return $plan
}

# -Network and the install line against the group this machine is in ($Group, '' = in none). A group never changes its kind.
function Assert-NetworkSwitches([string]$Group, [string]$LineKind) {
    if ($Network -notin '', 'tailscale', 'local') { Fail 2 "-Network is tailscale or local, not '$Network'" }
    if ($Network -ne '' -and $Group -ne '' -and $Network -ne $Group) {
        if ($Group -eq 'tailscale') {
            Fail 2 (@('this group already uses Tailscale. A group cannot change', 'to a local network in this version. Nothing was changed.'
                    '  To go on with this group, run the installer again without -Network.'
                    '  To start a group on a local network, install Kheira as a main machine', '  on a machine that is in no group yet.') -join "`n")
        }
        Fail 2 (@('this group already uses a local network. A group cannot', 'change to Tailscale in this version. Nothing was changed.'
                '  To go on with this group, run the installer again without -Network.'
                '  To start a Tailscale group, install Kheira as a main machine on a', '  machine that is in no group yet.') -join "`n")
    }
    if ($LineKind -eq '') { return }
    if ($Network -ne '') { Fail 2 '-Network is for a new main machine (-Overlord): the install line already says how this machine connects. Nothing was changed.' }
    if ($Group -ne '' -and $Group -ne $LineKind) {
        $says = if ($Group -eq 'local') { 'on a local network, and the install line is for a group that uses Tailscale' } else { 'that uses Tailscale, and the install line is for a group on a local network' }
        Fail 2 "this machine is already in a group $says. Nothing was changed. To leave the old group, run install.ps1 -Uninstall -Purge first."
    }
}

# The other switches, once the kind is known. $NeedsAddress: a main machine that has no network range yet.
function Assert-KindSwitches([string]$Kind, [bool]$NeedsAddress) {
    if ($Address -ne '' -and -not ($Kind -eq 'local' -and $NeedsAddress)) { Fail 2 '-Address is for a new main machine on a local network (-Overlord -Network local). Nothing was changed.' }
    if ($Kind -ne 'local' -or -not $Overlord) { return }
    if ($AuthKeyFile -ne '') { Fail 2 'a group on a local network uses no auth key: leave out -AuthKeyFile. Nothing was changed.' }
    $stop = Get-SystemInstallStop (Test-Admin) $Mode
    if ($stop) { Fail $stop.Code $stop.Say }
}

function Get-FirewallRule([string]$Name) {
    if (Get-Command Get-NetFirewallRule -ErrorAction SilentlyContinue) { Get-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue }
}

# Made again on every run: the ranges can have changed. Never open on a Public network and never to another range.
# -ErrorAction in full: the commands of a Windows module do not see this script's $ErrorActionPreference.
function Set-FirewallRules([object[]]$Rules) {
    foreach ($r in $Rules) {
        try {
            Get-FirewallRule $r.Name | Remove-NetFirewallRule -ErrorAction Stop
            New-NetFirewallRule -DisplayName $r.Name -Description 'Kheira on a local network (made by install.ps1, removed by install.ps1 -Uninstall)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $r.Port -Profile Private, Domain -RemoteAddress $r.From -ErrorAction Stop | Out-Null
        } catch { Fail 6 "cannot add the firewall rule '$($r.Name)': $($_.Exception.Message). Run the installer again." }
    }
}

# The trusted roots of the machine. .NET, not the drive Cert: (Windows PowerShell started from pwsh cannot load it).
function Open-RootStore([string]$Access) {
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { return }
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store([System.Security.Cryptography.X509Certificates.StoreName]::Root, [System.Security.Cryptography.X509Certificates.StoreLocation]::LocalMachine)
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]$Access)
    return $store
}

function Get-RootCertificates([string]$Name) {
    $store = Open-RootStore 'ReadOnly'
    if ($null -eq $store) { return }
    try { foreach ($c in $store.Certificates) { if ($c.Subject -ceq "CN=$Name") { $c } } } finally { $store.Close() }
}

# The core makes the certificate when it starts for the first time. $true = trusted now.
function Add-RootCertificate([string]$File) {
    for ($i = 0; $i -lt $WaitS -and -not [System.IO.File]::Exists($File); $i++) { Start-Sleep -Seconds 1 }
    if (-not [System.IO.File]::Exists($File)) {
        Fail 7 "Kheira is installed, but it made no certificate within ${WaitS}s ($File); service $ServiceName is $(Get-BootServiceState); last boot.log lines:`n$(Get-BootLogTail)"
    }
    try {
        $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $File
        $name = @(Get-LocalRemovalPlan (Get-ThisHostName))[-1].Name
        if ($cert.Subject -cne "CN=$name") {   # -Uninstall would not find it again
            Write-Host "trellis install: WARNING: Kheira's certificate is '$($cert.Subject -replace '^CN=', '')' and this machine's would be '$name', so it was not added to the trusted certificates: browsers on this machine will show a warning."
            return $false
        }
        $store = Open-RootStore 'ReadWrite'
        try { $store.Add($cert) } finally { $store.Close() }
    } catch { Fail 6 "Kheira is installed, but this machine does not trust its certificate yet: $($_.Exception.Message). Run the installer again." }
    return $true
}

function Find-LocalPart([hashtable]$Part) { if ($Part.Do -eq 'rule') { Get-FirewallRule $Part.Name } else { Get-RootCertificates $Part.Name } }

# What cannot be removed is named here, and by Test-TrellisClean after it.
function Remove-LocalNetwork {
    foreach ($part in @(Get-LocalRemovalPlan (Get-ThisHostName))) {
        $what = if ($part.Do -eq 'rule') { "the firewall rule '$($part.Name)'" } else { "the trusted certificate '$($part.Name)'" }
        try {
            $found = @(Find-LocalPart $part)
            if ($found.Count -eq 0) { continue }
            if ($part.Do -eq 'rule') { $found | Remove-NetFirewallRule -ErrorAction Stop }
            else {
                $store = Open-RootStore 'ReadWrite'
                try { foreach ($c in $found) { $store.Remove($c) } } finally { $store.Close() }
            }
            Write-Host "trellis install: removed $what"
        } catch { Write-Host "trellis install: could not remove ${what}: $($_.Exception.Message)" }
    }
}

function Assert-CanInstall {
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { Fail 3 'install.ps1 is for Windows; use install.sh on Linux' }
    if ($arch -ne 'AMD64') { Fail 3 "unsupported architecture $arch (amd64 only)" }
    if ($Mode -eq 'system' -and -not (Test-Admin)) { Fail 3 'run as Administrator (or leave out -Mode system to install for your user, no admin needed)' }
    if ($Isolation -and $Mode -ne 'user') { Fail 2 '-Isolation adds the admin helper to a user install; leave out -Mode system (a system install already has isolation)' }
    if ($Mode -eq 'user') { Assert-NoRunningSystemInstall }
}

function Register-BootService([string]$boot, [string]$BootLog, [string[]]$ServeArgs) {
    try {
        # Upgrade: the service already exists (CreateService would fail with ERROR_SERVICE_EXISTS), so delete it first.
        if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
            & $boot uninstall --mode system | Out-Host
            if ($LASTEXITCODE -ne 0) { & sc.exe delete $ServiceName | Out-Null }
        }
        & $boot install --bin-dir $Bin --state-dir $State --mode system --log $BootLog -- @ServeArgs | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "trellis-boot install exited $LASTEXITCODE" }
    } catch { Fail 6 "cannot register the $ServiceName service: $($_.Exception.Message). Run the installer again." }
}

# What an upgrade without a join line needs from this machine's pin. The file is only read. The address of the main machine comes from
# the pin of the core when it has one: `trellisd realm set-address` writes there.
function Read-Pin {
    try { $pin = [System.IO.File]::ReadAllText($PinFile) | ConvertFrom-Json } catch { Fail 6 "cannot read ${PinFile}: $($_.Exception.Message); nothing was changed" }
    $addr = [string]$pin.overlord_addr
    try { $addr = [string]([System.IO.File]::ReadAllText([System.IO.Path]::Combine($State, 'realm', 'pin.json')) | ConvertFrom-Json).overlord_addr } catch { }
    return @{ realm_id = [string]$pin.realm_id; overlord_host = [string]$pin.overlord_host; overlord_addr = $addr }
}

function Install-Trellis {
    # A machine that has joined is upgraded from a folder without a join line (ax0 4.3, way 1).
    $upgrade = $JoinArg -eq '' -and $From -ne '' -and -not $Overlord -and [System.IO.File]::Exists($PinFile)
    # -Overlord (spec 013 decision 7, E24-S08): the same signed artifact, role overlord, no join argument; -From is the dist dir.
    if ($Overlord) {
        if ($JoinArg -ne '') { Fail 2 '-Overlord takes no join argument' }
        if ($From -eq '') { Fail 2 'usage: install.ps1 -Overlord -From <dist dir> [-Network tailscale|local] [-Address <ip>] [-AuthKeyFile <file>]' }
        $j = @{ get_url = ''; authkey = '' }
        if ($AuthKeyFile -ne '') {
            if (-not (Test-Path -LiteralPath $AuthKeyFile -PathType Leaf)) { Fail 2 "-AuthKeyFile $AuthKeyFile is not a file" }
            $j.authkey = ([System.IO.File]::ReadAllText($AuthKeyFile)).Trim()
        }
    } elseif ($upgrade) { $j = Read-Pin }
    else {
        if ($JoinArg -eq '') { Fail 2 'usage: install.ps1 [-From <dir>] <join-arg> | -From <dir> (upgrade of a machine that has joined) | -Overlord -From <dir> | -Uninstall [-Purge]' }
        $j = ConvertFrom-TrellisJoinArg $JoinArg
    }
    if ($From -ne '' -and -not (Test-Path -LiteralPath $From -PathType Container)) { Fail 2 "-From $From is not a directory" }
    # How the group connects: the group this machine is in, else the join line, else -Network. '' = a new main machine, asked below.
    $group = Get-GroupKind
    $lineKind = if ($Overlord -or $upgrade) { '' } elseif ($j.net -eq 'local') { 'local' } else { 'tailscale' }
    Assert-NetworkSwitches $group $lineKind
    $kind = if ($group -ne '') { $group } elseif ($Overlord) { $Network } else { $lineKind }
    $ranges = @(if ($Overlord -and $group -eq 'local') { Get-LocalRanges })
    $needsAddress = $Overlord -and $ranges.Count -eq 0
    if ($kind -ne '') { Assert-KindSwitches $kind $needsAddress }
    if (-not $WhatIfPreference) { Assert-CanInstall }
    $work = Join-TrellisPath ([System.IO.Path]::GetTempPath()) ('trellis-install-' + [guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($work)
    $had = $null   # set when this run begins to stop things
    try {
        # 1. SHA256SUMS against the join argument, then every file against SHA256SUMS, all before installing.
        Get-TrellisFile $j 'SHA256SUMS' (Join-TrellisPath $work 'SHA256SUMS')
        $wantSums = if ($Overlord -or $upgrade) { Get-TrellisSha256 (Join-TrellisPath $work 'SHA256SUMS') } else { $j.sums_sha256 }
        $sums = Read-TrellisSums (Join-TrellisPath $work 'SHA256SUMS') $wantSums
        $names = @('windows-amd64/trellisd.exe', 'windows-amd64/trellis-boot.exe') + $(if ($Isolation) { @('windows-amd64/trellis-priv.exe') } else { @() }) +
            @($sums.Keys | Where-Object { $_ -like 'policy/*' -and $_ -notlike '*.sig.json' } | Sort-Object)
        foreach ($n in $names) {
            $dest = Join-TrellisPath $work ($n -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            Get-TrellisFile $j $n $dest
            Test-TrellisFile $sums $n $dest
        }
        Write-Host "trellis install: checksums ok: SHA256SUMS and $($names.Count) files"

        # A main machine: how the others reach it. Asked and checked here, before anything on the machine changes.
        if ($kind -eq '') { $kind = Read-GroupKind; Assert-KindSwitches $kind $needsAddress }
        $lan = @{}   # the steps of a main machine on a local network by name; empty for every other install
        if ($Overlord -and $kind -eq 'local') {
            foreach ($s in $(if ($needsAddress) { Resolve-LocalNetwork } else { Get-LocalNetworkSteps $ranges })) { $lan[$s.Do] = $s }
        }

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
        if ($Mode -eq 'system') { Assert-NoUserLinks }
        $agentSteps = @(); $screenUser = ''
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
            if ($bundlePlan -eq 'older') { Fail 6 "the agent part in these files is version $agentVersion, older than the installed $installed; nothing was changed" }
            if ($bundlePlan -eq 'same') { Write-Host "trellis install: agent part: already at $installed" }
            else { Write-Host "trellis install: agent part: version $agentVersion will be installed" }
            $agent = if ($Overlord) { 'overlord' } else { 'missioner' }
            $agentSteps = @(Get-AgentPartPlan (Get-AgentPartFacts $agent $bundlePlan))
            $starter = ''; $starterUser = ''
            if ($agentSteps -contains 'convert-starter') {
                $starter = Convert-Starter (Read-Starter (Get-AgentPaths).Run) $Bin $DataDir
                $starterUser = Get-StarterUser $starter
            }
            $screenUser = Resolve-DesktopUser $DesktopUser $starterUser
            if ($starter -ne '' -and $DesktopUser -ne '' -and $screenUser -ne $starterUser) { $starter = Set-StarterUser $starter $screenUser }
            Write-Host "trellis install: desktop control runs for $screenUser (-DesktopUser <name> names another one)"
        }

        $does = if ($upgrade) { "upgrade Trellis ($Mode mode), keep the pin, the invite, the key file and the settings" }
            else { "install Trellis ($Mode mode), write config and key files, pin the realm" }
        if (-not $PSCmdlet.ShouldProcess($DataDir, "$does, register and start the boot " + $(if ($Mode -eq 'user') { 'logon task' } else { 'service' }))) { return 0 }

        # 2. Binaries, browser, and policy.
        # Stop-UserTask is user mode only; Remove-OldBootTask and Stop-BootService are system mode only (each is a no-op in the other mode).
        $had = Get-StoppedParts ($agentSteps.Count -gt 0)
        Stop-UserTask
        if ($agentSteps.Count -gt 0) { Stop-AgentTask }
        Remove-OldBootTask
        Stop-BootService
        Get-Process trellis-boot, trellisd, chrome-headless-shell -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        if ($Mode -eq 'system') { Protect-DataFolder $screenUser }
        foreach ($d in $Bin, $State, $Fleetd, $ConfigDir, $PolicyDir) { [void][System.IO.Directory]::CreateDirectory($d) }
        Set-VaultAcl $State
        Set-VaultAcl $ConfigDir
        foreach ($n in $names) {
            $src = Join-TrellisPath $work ($n -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            if ($n -like 'policy/*') { $dst = Join-TrellisPath $PolicyDir ($n.Substring(7) -replace '/', '\') } else { $dst = Join-TrellisPath $Bin (Split-Path -Leaf $src) }
            [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $dst))
            $why = Invoke-Retry { [System.IO.File]::Copy($src, $dst, $true) }
            if ($why -ne '') { Fail 6 "cannot write $dst ($why). Run the installer again." }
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

        # 3. Config, auth key, invite, pin (vault DACL), then `trellisd realm pin`. An upgrade writes the config only.
        $existing = if (Test-Path -LiteralPath $ConfigFile) { [System.IO.File]::ReadAllText($ConfigFile) } else { '' }
        # An upgrade writes [fleet] only when it is gone: an uninstall that keeps the state removes core.toml.
        $cfgText = if ($upgrade -and (Test-TomlTable $existing 'fleet')) { $existing }
            elseif ($kind -eq 'local') { Set-TomlTable $existing 'fleet' @('enabled = true', 'network = "local"') }
            else { Get-FleetConfig $existing (Join-TrellisPath $Fleetd 'authkey') }
        $GetDir = Join-TrellisPath $DataDir 'get'
        if ($Overlord) {
            # No network key for a Tailscale group: a core older than 1.5.0 refuses a key it does not know.
            # A local group that has its ranges keeps both lines as they are.
            $how = @(if ($kind -ne 'local') { 'authkey_file = "' + (Join-TrellisPath $Fleetd 'authkey').Replace('\', '\\') + '"' }
                elseif ($needsAddress) { 'network = "local"'; 'local_subnets = ["' + ($lan.config.Subnets -join '", "') + '"]' })
            $cfgText = Set-TomlTable $existing 'fleet' (@('enabled = true') + $how + @('get_dir = "' + $GetDir.Replace('\', '\\') + '"')) -KeepOther
        }
        if ($hasBrowser) {
            $chromeExe = Join-TrellisPath $BrowserDir ($BrowserBinRel -replace '/', [System.IO.Path]::DirectorySeparatorChar)
            $cfgText = Set-PaneConfig $cfgText $chromeExe $wantBinSha -KeepOther:($upgrade -or $Overlord)
        }
        if ($cfgText -cne $existing) {
            if ($existing -ne '') { [System.IO.File]::Copy($ConfigFile, "$ConfigFile.bak-$(Get-Date -Format yyyyMMdd-HHmmss)", $true) }
            Write-TrellisFile $ConfigFile $cfgText
        }
        if (-not $upgrade -and $kind -ne 'local' -and (-not $Overlord -or $j.authkey -ne '')) { Write-TrellisFile (Join-TrellisPath $Fleetd 'authkey') ($j.authkey + "`n") }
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
        elseif (-not $upgrade) {
        if ($j.invite -ne '') { Write-TrellisFile (Join-TrellisPath $Fleetd 'invite') ($j.invite + "`n") }
        $pin = '{"realm_id":"' + $j.realm_id + '","realm_pub":"' + $j.realm_pub + '","epoch":' + $j.epoch +
            ',"overlord_node_key":"' + $j.overlord_node_key + '","overlord_host":"' + $j.overlord_host + '"' +
            $(if ($kind -eq 'local') { ',"overlord_addr":"' + $j.overlord_addr + '"' }) + '}' + "`n"
        Write-TrellisFile $PinFile $pin
        Set-VaultAcl $State
        Invoke-Trellisd realm pin $PinFile --state-dir $State | Out-Host
        if ($LASTEXITCODE -ne 0) { Fail 6 'trellisd realm pin failed (pinned to another realm? run -Uninstall -Purge first)' }
        }

        if ($lan.firewall) { Set-FirewallRules $lan.firewall.Rules }

        # 4. SCM service TrellisBoot (LocalSystem, automatic, restart forever) via `trellis-boot.exe install`, then start.
        #    `trellisd serve` needs its agent endpoint (the default pipe `trellis ctl` and the agent part use), like --socket in the Linux unit.
        $boot = Join-TrellisPath $Bin 'trellis-boot.exe'
        $bootLog = Join-TrellisPath $DataDir 'logs\boot.log'
        $serveArgs = @('--ledger', (Join-TrellisPath $State 'ledger.db'), '--policy', $PolicyDir, '--pipe', '\\.\pipe\trellis-core')
        if ($Mode -eq 'system') { Register-BootService $boot $bootLog $serveArgs }
        # The agent part goes in before the service starts (checked above; no steps for a core-only install).
        if ($agentSteps.Count -gt 0) { Install-AgentPart -Plan $agentSteps -Work $work -Agent $agent -User $screenUser -Starter $starter }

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
            if ($kind -eq 'local') {
                $trusted = Add-RootCertificate $lan.certificate.File
                $open = @($lan.firewall.Rules | ForEach-Object { "$($_.Name) $($_.Port)" }) -join ', '
                Write-Host "trellis install: firewall: $($lan.firewall.Rules.Count) rules added, private networks only`n                 ($open, from $($lan.config.Subnets -join ', '))"
                if ($trusted) { Write-Host "trellis install: this machine now trusts Kheira's own certificate`n                 (removed again by install.ps1 -Uninstall)" }
                Write-Host 'trellis install: main machine installed. Connection: local network'
            }
            # The agent part runs by now; print the one-time first-run link.
            Invoke-Trellisd setup --state-dir $State --core-config $ConfigFile | Out-Host
            if ($LASTEXITCODE -ne 0) { Fail 6 'trellisd setup failed' }
            if ($kind -ne 'local') { Write-Host 'trellis install: overlord installed; open the link above to finish setup' }
            return 0
        }
        # 5. Wait for the join.
        if ($kind -eq 'local') { Write-Host "trellis install: installed; waiting up to ${WaitS}s for $($j.overlord_host) ($($j.overlord_addr))" }
        else { Write-Host "trellis install: installed; waiting up to ${WaitS}s for the link to $($j.overlord_host)" }
        $st = $null
        for ($i = 0; $i -lt $WaitS; $i++) {
            $st = $null
            try { $st = (Invoke-Trellisd realm status --state-dir $State 2>$null | Out-String) | ConvertFrom-Json } catch { }
            if ($null -ne $st -and $st.state -eq 'connected') {
                if ($kind -eq 'local') { Write-Host "trellis install: joined: this machine is connected to $($j.overlord_host)"; return 0 }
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
        if ($kind -eq 'local' -and $last -in 'connecting', 'not-connected') {
            Fail 7 (@("cannot reach the main machine at $($j.overlord_addr) ($($j.overlord_host))."
                    '  Check that it is switched on, that both machines are on the same network,'
                    '  and that its firewall lets this machine in. Kheira keeps trying.'
                    '  If the main machine has a new address, run here as Administrator:'
                    '    trellisd realm set-address <new address>') -join "`n")
        }
        if ($kind -eq 'local' -and $last -in 'denied', 'revoked') {   # it was reached and said no: another cause, another way out
            Fail 7 "the main machine $($j.overlord_host) ($($j.overlord_addr)) did not let this machine in ($last).`n  An install line works once and for a limited time. Make a new one on the`n  Team page of the main machine and run it here."
        }
        Fail 7 "the link is not up after ${WaitS}s (last state $last); service $ServiceName is $(Get-BootServiceState); last boot.log lines:`n$(Get-BootLogTail)"
    } catch {
        $failure = $_
        if ($null -ne $had) { Restart-Stopped $had }
        throw $failure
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
        foreach ($part in @(Get-LocalRemovalPlan (Get-ThisHostName))) {
            if (@(Find-LocalPart $part).Count -gt 0) {
                Write-Host "leftover $(if ($part.Do -eq 'rule') { 'firewall rule' } else { 'certificate' }): $($part.Name)"
                $left++; $nonState++
            }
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
    if ($Mode -eq 'system') {
        foreach ($d in @(Get-OpenFolders)) { Write-Host "open folder: $d (an ordinary user can write to it; running the installer again closes it)"; $left++ }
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
    Remove-LocalNetwork
    Remove-TrellisTree $TrellisPF
    if ($Purge) {
        Remove-TrellisTree $DataDir
        Remove-AgentVariables
        Write-Host 'trellis install: removed the boot service, the agent part, binaries, browser, agent users, config and state'
    } else {
        $paths = Get-AgentPaths
        Remove-Item -LiteralPath $ConfigFile, (Join-TrellisPath $ConfigDir 'owner-keys.json'), $PolicyDir, $LogsDir, $paths.Run, $paths.SlotMjs, $paths.SlotCmd, $paths.UiaTmp -Recurse -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath $ConfigDir -Filter 'core.toml.bak-*' -ErrorAction SilentlyContinue | Remove-Item -Force
        Get-ChildItem -LiteralPath $DataDir -Filter 'aux-run.cmd.bak-*' -ErrorAction SilentlyContinue | Remove-Item -Force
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
        if (($Network -ne '' -or $Address -ne '') -and ($Uninstall -or $Check)) { Fail 2 '-Network and -Address are install switches' }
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
