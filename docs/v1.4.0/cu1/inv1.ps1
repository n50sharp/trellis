Get-Date -Format o
"--- TrellisAux task"
$t = Get-ScheduledTask -TaskName TrellisAux -ErrorAction SilentlyContinue
if ($t) { $t.Principal | Format-List UserId,LogonType,RunLevel | Out-String; ($t.Actions | Format-List Execute,Arguments,WorkingDirectory | Out-String) }
Get-ScheduledTask | ? { $_.TaskName -like 'Trellis*' } | % { "$($_.TaskName) state=$($_.State) user=$($_.Principal.UserId)" }
"--- aux/node processes (session id, user)"
Get-CimInstance Win32_Process -Filter "Name='node.exe' or Name='trellisd.exe' or Name='powershell.exe'" | % { "$($_.ProcessId) sess=$($_.SessionId) $($_.Name) :: $(($_.CommandLine -replace '\s+',' ').Substring(0,[Math]::Min(180,($_.CommandLine+'').Length)))" }
"--- Trellis dir"
Get-ChildItem C:\ProgramData\Trellis -Force | % { $_.Name }
