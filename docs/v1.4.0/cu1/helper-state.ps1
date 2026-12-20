Get-Date -Format o
"--- helper processes"
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ? { $_.CommandLine -match 'uia-helper' } | % { $p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; "pid=$($_.ProcessId) session=$($_.SessionId) parent=$($_.ParentProcessId) started=$($p.StartTime.ToString('o')) cmd=$(($_.CommandLine -replace '-TokenFile\s+\S+','-TokenFile <elided>'))" }
"--- parent of helper"
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ? { $_.CommandLine -match 'uia-helper' } | % { $pp=Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ParentProcessId)" -ErrorAction SilentlyContinue; "parent: $($pp.Name) pid=$($pp.ProcessId) sess=$($pp.SessionId)" }
"--- trellis-uia tasks"
Get-ScheduledTask | ? { $_.TaskName -like 'trellis-uia-*' } | % { $i=Get-ScheduledTaskInfo $_; "$($_.TaskName) state=$($_.State) user=$($_.Principal.UserId) logon=$($_.Principal.LogonType) run=$($_.Principal.RunLevel) lastRun=$($i.LastRunTime) lastResult=$($i.LastTaskResult)" }
"--- notepad processes"
Get-Process notepad -ErrorAction SilentlyContinue | % { "notepad pid=$($_.Id) sess=$($_.SessionId) started=$($_.StartTime.ToString('o'))" }
