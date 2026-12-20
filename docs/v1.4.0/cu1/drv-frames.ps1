param([string]$NotepadHandle)
. C:\Users\<owner-user>\cu1-scratch\s1-run.ps1
$sc='C:\Users\<owner-user>\cu1-scratch'; $log="$sc\frames.log"; Remove-Item $log -ErrorAction SilentlyContinue
$name="cu1-frames-$([guid]::NewGuid().ToString('N').Substring(0,6))"
try {
  Start-Session1Task "$sc\s1-frames.ps1" "-Log `"$log`" -NotepadHandle $NotepadHandle" $name
  if(-not (Wait-TaskEnd $name 400)){ "TIMEOUT waiting for the task" }
} finally { Remove-Task $name }
if(Test-Path $log){ Get-Content $log } else { "no log written" }
"leftover cu1 tasks: $(@(Get-ScheduledTask | ? TaskName -like 'cu1-*').Count)"
