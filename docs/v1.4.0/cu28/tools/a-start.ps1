# A: who am I / what does Get-StartApps say / which Blender files and processes exist (read only)
Get-Date -Format o
"whoami=" + [Environment]::UserName + " session=" + (Get-Process -Id $PID).SessionId + " interactive=" + [Environment]::UserInteractive
"--- Get-StartApps | Blender|Notepad|Calc|Earth|Excel|Paint"
Get-StartApps | Where-Object { $_.Name -match 'blend|notepad|calc|earth|excel|paint' } | Sort-Object Name | ForEach-Object { "$($_.Name) | $($_.AppID)" }
"--- count of Get-StartApps: " + @(Get-StartApps).Count
"--- Start menu folders: *.lnk matching blend"
foreach ($d in @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")) { "dir: $d"; if (Test-Path $d) { Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match 'blend' } | ForEach-Object { $_.FullName + "  " + $_.LastWriteTime.ToString('o') } } }
"--- Blender in the registry (uninstall, App Paths)"
foreach ($k in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall') { Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath; if ($p.DisplayName -match 'blender') { "$k | $($p.DisplayName) | $($p.DisplayVersion) | $($p.InstallLocation)" } } }
foreach ($k in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths') { Get-ChildItem $k -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match 'blend|notepad|calc|earth|excel|mspaint' } | ForEach-Object { "$k\$($_.PSChildName) = " + (Get-ItemProperty $_.PSPath).'(default)' } }
"--- Blender folders"
Get-ChildItem 'C:\Program Files\Blender Foundation' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
"--- Blender processes"
Get-Process | Where-Object { $_.ProcessName -match 'blender' } | ForEach-Object { "pid=$($_.Id) name=$($_.ProcessName) session=$($_.SessionId) path=$($_.Path)" }
"(end)"
