# cu18 step 2, read-only: who runs claude.exe for the core, which home and which sign-in file. No token is printed.
$ErrorActionPreference = "Continue"; $ProgressPreference = "SilentlyContinue"
"== now (UTC) " + (Get-Date).ToUniversalTime().ToString("o")
"== sc qc TrellisBoot"; sc.exe qc TrellisBoot
"== sc query TrellisBoot"; sc.exe query TrellisBoot
"== service registry Environment value (names only)"
$k = "HKLM:\SYSTEM\CurrentControlSet\Services\TrellisBoot"
(Get-ItemProperty $k -EA SilentlyContinue).Environment | ForEach-Object { ($_ -split "=",2)[0] }
"== processes: trellis*, claude*, node* (name, pid, ppid, owner, started, cmdline cut at 220)"
Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(trellis|claude|node|aux)' } | ForEach-Object {
  $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner -EA SilentlyContinue
  "{0} pid={1} ppid={2} owner={3}\{4} start={5} cmd={6}" -f $_.Name,$_.ProcessId,$_.ParentProcessId,$o.Domain,$o.User,$_.CreationDate.ToUniversalTime().ToString("o"),(($_.CommandLine -replace '\s+',' ') + " ").Substring(0,[Math]::Min(220,$_.CommandLine.Length))
}
"== machine env that matters (names; values only for non-secret path vars)"
foreach ($n in "CLAUDE_CONFIG_DIR","HOME","USERPROFILE","APPDATA","LOCALAPPDATA","ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX") {
  $m = [Environment]::GetEnvironmentVariable($n,"Machine"); $u = [Environment]::GetEnvironmentVariable($n,"User")
  $secret = $n -match 'KEY|TOKEN'
  "{0}: machine={1} user(winuser)={2}" -f $n, $(if($m){ if($secret){"<set>"}else{$m} }else{"<unset>"}), $(if($u){ if($secret){"<set>"}else{$u} }else{"<unset>"})
}
"== machine PATH entries containing claude / .local"
([Environment]::GetEnvironmentVariable("Path","Machine") -split ";") | Where-Object { $_ -match 'claude|\.local' }
"== candidate credential/config files (path, size, modified UTC; never contents)"
$c = @("C:\Users\winuser\.claude","C:\Windows\System32\config\systemprofile\.claude","C:\Windows\ServiceProfiles\LocalService\.claude","C:\Windows\ServiceProfiles\NetworkService\.claude","C:\ProgramData\Trellis")
foreach ($d in $c) { "-- $d exists=$(Test-Path $d)"
  if (Test-Path $d) { Get-ChildItem $d -Force -EA SilentlyContinue | Where-Object { $_.Name -match 'credential|\.claude\.json|settings|auth|token|oauth' -or $_.PSIsContainer -eq $false } | Select-Object -First 40 | ForEach-Object { "{0} {1} {2}" -f $_.FullName,$_.Length,$_.LastWriteTimeUtc.ToString("o") } } }
foreach ($f in "C:\Users\winuser\.claude.json","C:\Windows\System32\config\systemprofile\.claude.json") { if (Test-Path $f) { $i=Get-Item $f -Force; "{0} {1} {2}" -f $i.FullName,$i.Length,$i.LastWriteTimeUtc.ToString("o") } else { "$f <absent>" } }
"== claude.exe file"
Get-Item "C:\Users\winuser\.local\bin\claude.exe" | ForEach-Object { "{0} {1} {2}" -f $_.FullName,$_.Length,$_.LastWriteTimeUtc.ToString("o"); $_.VersionInfo.ProductVersion }
