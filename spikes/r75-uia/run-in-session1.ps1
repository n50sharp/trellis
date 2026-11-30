# Run a script in the logged-in user's desktop session (session 1) from an ssh shell (session 0).
# One-off scheduled task, LogonType Interactive (= schtasks /IT) so it gets the console desktop; always deleted afterwards.
param([Parameter(Mandatory)][string]$Script, [string]$ScriptArgs = '', [ValidateSet('Limited','Highest')][string]$RunLevel = 'Limited', [int]$TimeoutSec = 120)
$ErrorActionPreference = 'Stop'
$user = $env:USERNAME
$name = 'r75-uia-oneoff-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$outDir = 'C:\Users\ngomc\r75-uia\out'; New-Item -ItemType Directory -Force $outDir | Out-Null
$tlog = Join-Path $outDir "$name.log"
$arg = "/c powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Script`" $ScriptArgs > `"$tlog`" 2>&1"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $arg
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel $RunLevel
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds ($TimeoutSec + 30)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
try {
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
  Start-ScheduledTask -TaskName $name
  # wait for it to really start (state flips Ready -> Queued/Running), then for it to finish
  $t0 = Get-Date; $started = $false
  while (-not $started -and ((Get-Date) - $t0).TotalSeconds -lt 15) { Start-Sleep -Milliseconds 300; $started = ((Get-ScheduledTask -TaskName $name).State -eq 'Running') -or ((Get-ScheduledTaskInfo -TaskName $name).LastRunTime -gt $t0.AddSeconds(-2)) }
  $end = (Get-Date).AddSeconds($TimeoutSec)
  do { Start-Sleep -Milliseconds 500; $st = (Get-ScheduledTask -TaskName $name).State } while ($st -eq 'Running' -and (Get-Date) -lt $end)
  $info = Get-ScheduledTaskInfo -TaskName $name
  "task $name state=$st lastResult=0x{0:X}" -f $info.LastTaskResult
  if ($st -eq 'Running') { Stop-ScheduledTask -TaskName $name; 'timeout: task stopped' }
} finally {
  if (Test-Path $tlog) { '--- task stdout/stderr ---'; Get-Content $tlog; Remove-Item $tlog -ErrorAction SilentlyContinue }
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { "WARN: task $name still present" } else { "task $name deleted" }
}
