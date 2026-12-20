# ssh entry: run one session-1 script, print its log, check no cu2 task is left.
param([string]$Script,[string]$ScriptArgs='',[string]$LogName,[int]$TimeoutS=300)
$sc=Join-Path $env:USERPROFILE 'cu2-scratch'
$env:CU2_USER=(Get-CimInstance Win32_ComputerSystem).UserName.Split('\')[-1]
. "$sc\s2-run.ps1"
$log="$sc\$LogName"; Remove-Item $log -ErrorAction SilentlyContinue
$name="cu2-run-$([guid]::NewGuid().ToString('N').Substring(0,6))"
try { Start-Session1Task "$sc\$Script" "-Log `"$log`" $ScriptArgs" $name; if(-not (Wait-TaskEnd $name $TimeoutS)){ "TIMEOUT" } } finally { Remove-Task $name }
if(Test-Path $log){ Get-Content $log } else { "no log written" }
"leftover cu2 tasks: $(@(Get-ScheduledTask | ? TaskName -like 'cu2-*').Count)"
