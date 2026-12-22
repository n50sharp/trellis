# L: the installed helper and launch.ts on Ryzen (read only): hash and the lines that matter
$h = 'C:\ProgramData\Trellis\aux\a\node_modules\@trellis\pane\src\desktop\helper\uia-helper.ps1'
$l = 'C:\ProgramData\Trellis\aux\a\node_modules\@trellis\pane\src\desktop\launch.ts'
foreach ($f in $h, $l) { "$f sha256=" + (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.Substring(0,16) + " size=" + (Get-Item -LiteralPath $f).Length }
Select-String -LiteralPath $h -Pattern "Get-StartApps|shell:AppsFolder\\' \+ \$appId|StartMenuProgram \$appId" | ForEach-Object { "helper:$($_.LineNumber): " + $_.Line.Trim().Substring(0, [Math]::Min(200, $_.Line.Trim().Length)) }
Select-String -LiteralPath $l -Pattern "A program to start must be a .exe|function splitCommandLine|const isCommandLine" | ForEach-Object { "launch.ts:$($_.LineNumber): " + $_.Line.Trim().Substring(0, [Math]::Min(160, $_.Line.Trim().Length)) }
"Kheira version file: " + ((Get-ChildItem 'C:\ProgramData\Trellis' -Filter 'VERSION*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + '=' + (Get-Content $_.FullName -TotalCount 1) }) -join '; ')
