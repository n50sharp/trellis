# Read-only inventory: is Google Earth / Microsoft Excel installed on this machine? Nothing is started or installed.
Get-Date -Format o
$pat='earth|excel|microsoft 365|office|winword'
"--- Uninstall registry (HKLM 64/32, HKCU), name matches"
$keys='HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
$all=Get-ItemProperty $keys -ErrorAction SilentlyContinue | ? { $_.DisplayName }
"total programs listed: $(@($all).Count)"
$all | ? { $_.DisplayName -match $pat } | % { "$($_.DisplayName) | v$($_.DisplayVersion) | $($_.Publisher) | loc=$($_.InstallLocation)" }
"--- Appx/MSIX packages, name matches"
Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue | ? { $_.Name -match $pat -or $_.PackageFamilyName -match $pat } | % { "$($_.Name) | $($_.Version) | $($_.InstallLocation)" }
"--- Start-menu shortcuts (all users + current user), name matches"
$sm=@("$env:ProgramData\Microsoft\Windows\Start Menu\Programs","$env:APPDATA\Microsoft\Windows\Start Menu\Programs")
foreach($d in $sm){ Get-ChildItem $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ? { $_.BaseName -match $pat } | % { $w=(New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName); "$($_.FullName) -> $($w.TargetPath)" } }
"--- Get-StartApps matches"
Get-StartApps | ? { $_.Name -match $pat } | % { "$($_.Name) | $($_.AppID)" }
"--- known exe paths"
$paths='C:\Program Files\Google\Google Earth Pro\client\googleearth.exe','C:\Program Files (x86)\Google\Google Earth Pro\client\googleearth.exe','C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE','C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE','C:\Program Files\Microsoft Office\Office16\EXCEL.EXE'
foreach($p in $paths){ "$(Test-Path $p) $p" }
"--- App Paths registry"
foreach($n in 'excel.exe','googleearth.exe'){ foreach($h in 'HKLM:','HKCU:'){ $k="$h\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$n"; if(Test-Path $k){ "$k = $((Get-ItemProperty $k).'(default)')" } else { "none $k" } } }
"--- Microsoft 365 / click-to-run"
if(Test-Path 'HKLM:\SOFTWARE\Microsoft\Office\ClickToRun\Configuration'){ $c=Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Office\ClickToRun\Configuration'; "ProductReleaseIds=$($c.ProductReleaseIds) Version=$($c.VersionToReport) Platform=$($c.Platform)" } else { "no ClickToRun config" }
"--- others the helper opens by name"
Get-StartApps | ? { $_.Name -match '^(Notepad|Calculator)$' } | % { "$($_.Name) | $($_.AppID)" }
