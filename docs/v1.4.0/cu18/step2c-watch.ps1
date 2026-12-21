# cu18 step 2c, read-only: watch for 75 s; when the core (trellisd) starts a claude.exe, record its owner, command line and start time,
# and copy the settings.json / system.md the bridge wrote in the temp dir (no token is in them), then print them. Starts and changes nothing.
$ProgressPreference="SilentlyContinue"; $out="D:\kheira-ci\cu18\watch"; New-Item -ItemType Directory -Force $out | Out-Null
"watch start (UTC) " + (Get-Date).ToUniversalTime().ToString("o")
$trellisd = (Get-CimInstance Win32_Process -Filter "Name='trellisd.exe'").ProcessId
"trellisd pid(s): $trellisd"
$seen = @{}; $end = (Get-Date).AddSeconds(75)
while ((Get-Date) -lt $end) {
  foreach ($dn in [IO.Directory]::GetDirectories("C:\Windows\SystemTemp","kheira-claude-*")) {
    if (-not $seen.ContainsKey($dn)) { $seen[$dn]=1; $nm = Split-Path $dn -Leaf
      "TEMPDIR $dn seen " + (Get-Date).ToUniversalTime().ToString("o")
      foreach ($f in "settings.json","system.md") { try { [IO.File]::Copy("$dn\$f", "$out\$nm-$f", $true); "  copied $f" } catch { "  copy $f failed: $($_.Exception.Message)" } } } }
  foreach ($p in [Diagnostics.Process]::GetProcessesByName("claude")) {
    if (-not $seen.ContainsKey("p$($p.Id)")) { $seen["p$($p.Id)"]=1
      $t = (Get-Date).ToUniversalTime().ToString("o")
      $w = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -EA SilentlyContinue
      if ($w -and $w.ParentProcessId -eq $trellisd) { $o = Invoke-CimMethod -InputObject $w -MethodName GetOwner -EA SilentlyContinue
        "CLAUDE pid=$($p.Id) ppid=$($w.ParentProcessId) owner=$($o.Domain)\$($o.User) session=$($w.SessionId) start=$($w.CreationDate.ToUniversalTime().ToString('o')) seen=$t"
        "  cmdline=" + $w.CommandLine } } }
  Start-Sleep -Milliseconds 5 }
"watch end (UTC) " + (Get-Date).ToUniversalTime().ToString("o")
foreach ($f in Get-ChildItem $out -EA SilentlyContinue) { "##### " + $f.Name + " (" + $f.Length + " bytes)"; Get-Content $f.FullName -Raw -Encoding UTF8 }
Remove-Item -Recurse -Force $out -EA SilentlyContinue
