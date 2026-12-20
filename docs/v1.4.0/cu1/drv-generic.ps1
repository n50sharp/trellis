param([string]$Script,[string]$ScriptArgs,[string]$LogName,[int]$TimeoutS=300)
. C:\Users\<owner-user>\cu1-scratch\s1-run.ps1
$sc='C:\Users\<owner-user>\cu1-scratch'; $log="$sc\$LogName"; Remove-Item $log -ErrorAction SilentlyContinue
$name="cu1-run-$([guid]::NewGuid().ToString('N').Substring(0,6))"
try { Start-Session1Task "$sc\$Script" "-Log `"$log`" $ScriptArgs" $name; if(-not (Wait-TaskEnd $name $TimeoutS)){ "TIMEOUT" } } finally { Remove-Task $name }
if(Test-Path $log){ Get-Content $log } else { "no log written" }
"leftover cu1 tasks: $(@(Get-ScheduledTask | ? TaskName -like 'cu1-*').Count)"
