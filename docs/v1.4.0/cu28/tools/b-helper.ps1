# B: where does the helper run (read only): its process, user, session; explorer.exe start time; the Kheira version
Get-Date -Format o
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'uia-helper' } | ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner; "helper pid=$($_.ProcessId) session=$($_.SessionId) owner=$($o.Domain)\$($o.User) started=$($_.CreationDate.ToString('o')) cmd=" + ($_.CommandLine -replace '\s+',' ').Substring(0, [Math]::Min(300, $_.CommandLine.Length)) }
Get-Process -Name explorer -ErrorAction SilentlyContinue | ForEach-Object { "explorer pid=$($_.Id) session=$($_.SessionId) start=$($_.StartTime.ToString('o'))" }
Get-Process -Name StartMenuExperienceHost, ShellExperienceHost, SearchHost -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName) pid=$($_.Id) session=$($_.SessionId) start=$($_.StartTime.ToString('o'))" }
"boot=" + (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToString('o')
"--- Blender 3.5 leftovers"
foreach ($p in 'C:\Program Files\Blender Foundation\Blender 3.5', "$env:APPDATA\Blender Foundation") { "$p exists=" + (Test-Path -LiteralPath $p) }
Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\blender" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName + " " + $_.LastWriteTime.ToString('o') }
"(end)"
