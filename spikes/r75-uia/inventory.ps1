# R75-7: read-only inventory of the box (no installs, no changes).
$ErrorActionPreference = 'SilentlyContinue'
"== OS"; (Get-CimInstance Win32_OperatingSystem | Select Caption,Version,BuildNumber | Format-List | Out-String).Trim()
"== Defender"; Get-MpComputerStatus | Select AMServiceEnabled,RealTimeProtectionEnabled,AntivirusEnabled,IsTamperProtected | Format-List | Out-String
"== Uninstall entries (Electron / WebView2 candidates)"
$keys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
Get-ItemProperty $keys | Where DisplayName | Select DisplayName,DisplayVersion,InstallLocation | Sort DisplayName | Format-Table -Auto | Out-String -Width 250
"== WebView2 runtime"
Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' | Select pv | Format-List | Out-String
"== Appx (Calculator, Notepad, Teams, etc.)"
Get-AppxPackage | Where {$_.Name -match 'Calculator|Notepad|Teams|WindowsTerminal|Whatsapp|Spotify|Discord|Slack|Todo|Outlook'} | Select Name,Version,InstallLocation | Format-Table -Auto | Out-String -Width 250
"== exe with resources\app.asar or electron.exe under common roots"
$roots = "$env:LOCALAPPDATA\Programs","$env:LOCALAPPDATA","$env:ProgramFiles","${env:ProgramFiles(x86)}","$env:APPDATA"
foreach ($r in $roots) { Get-ChildItem $r -Directory -ErrorAction SilentlyContinue | ForEach-Object { $d=$_.FullName; if ((Test-Path "$d\resources\app.asar") -or (Get-ChildItem $d -Directory -ErrorAction SilentlyContinue | Where { Test-Path "$($_.FullName)\resources\app.asar" })) { $d } } }
"== running electron-ish processes (module chrome_elf / libcef)"
Get-Process | Where { $_.Path -and (Test-Path (Join-Path (Split-Path $_.Path) 'resources\app.asar')) } | Select Name,Id,SessionId,Path | Format-Table -Auto | Out-String -Width 250
"== Trellis presence (read only, do not touch)"
Get-ScheduledTask | Where TaskName -match 'Trellis' | Select TaskName,State | Format-Table -Auto | Out-String
