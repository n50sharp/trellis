'time ' + (Get-Date -Format o)
'--- OS'
(Get-CimInstance Win32_OperatingSystem | ForEach-Object { $_.Caption + ' build ' + $_.BuildNumber })
'--- Get-AppxPackage (name like *paint*), all users view as current user'
Get-AppxPackage -Name '*paint*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ' ' + $_.Version + ' ' + $_.InstallLocation }
'(end appx; empty above = none)'
'--- Get-AppxPackage Microsoft.Paint exactly'
Get-AppxPackage -Name 'Microsoft.Paint' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ' ' + $_.Version }
'(end)'
'--- Get-Command mspaint.exe, mspaint'
Get-Command mspaint.exe -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }
Get-Command mspaint -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }
'(end)'
'--- where.exe mspaint.exe'
cmd /c "where mspaint.exe 2>&1"
'--- the two paths open-app (uia-helper.ps1 LaunchApp) tests'
$p1 = Join-Path (Join-Path $env:SystemRoot 'System32') 'mspaint.exe'; $p2 = Join-Path $env:SystemRoot 'mspaint.exe'
$p1 + ' exists=' + (Test-Path -LiteralPath $p1)
$p2 + ' exists=' + (Test-Path -LiteralPath $p2)
'--- WindowsApps alias folder'
$wa = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps'
'alias folder ' + $wa + ' exists=' + (Test-Path $wa)
Get-ChildItem $wa -Filter '*paint*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ' ' + $_.Length }
'--- Get-StartApps match paint'
Get-StartApps | Where-Object { $_.Name -match 'paint' } | ForEach-Object { $_.Name + ' | ' + $_.AppID }
'(end startapps)'
'--- Windows optional features: any Paint capability'
Get-WindowsCapability -Online -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'paint|mspaint' } | ForEach-Object { $_.Name + ' ' + $_.State }
'(end capability)'
