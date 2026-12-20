Get-Date -Format o
Get-Process -ErrorAction SilentlyContinue | ? { $_.ProcessName -match '^(notepad|calculatorapp|calc|applicationframehost|excel|googleearth|earth|mspaint)$' } | % { "$($_.ProcessName) pid=$($_.Id) sess=$($_.SessionId) title='$($_.MainWindowTitle -replace '.','*')'" }
"--- leftover scheduled tasks"
Get-ScheduledTask | ? { $_.TaskName -like 'trellis-uia-*' } | % { $i=Get-ScheduledTaskInfo $_; "$($_.TaskName) state=$($_.State) lastRun=$($i.LastRunTime) lastResult=$($i.LastTaskResult) action=$((($_.Actions[0].Arguments) -replace '-TokenFile.*','-TokenFile <elided>'))" }
"--- helper processes in any session"
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ? { $_.CommandLine -match 'uia-helper' } | % { "pid=$($_.ProcessId) sess=$($_.SessionId) parent=$($_.ParentProcessId) cmd=$(($_.CommandLine -replace '-TokenFile\s+\S+','-TokenFile <elided>'))" }
"--- loopback connections of powershell (helper client sockets)"
Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | ? { $_.RemoteAddress -eq '127.0.0.1' } | % { $p=Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'powershell') { "powershell pid=$($_.OwningProcess) local=$($_.LocalPort) remote=$($_.RemotePort)" } }
"--- aux node listening ports (session 0)"
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ? { $_.LocalAddress -eq '127.0.0.1' } | % { $p=Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'node' -and $p.SessionId -eq 0) { "node pid=$($_.OwningProcess) listen=$($_.LocalPort)" } }
