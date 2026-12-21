#!/bin/bash
# osrun.sh <script.ps1> : run the script in the owner's session via a one-off interactive scheduled task; print its output
S=$(dirname "$(readlink -f "$0")")
ID="cu20-run-$(date +%s)-$$"
scp -q -o BatchMode=yes "$1" "ryzen:C:/Users/Public/$ID.ps1" 2>/dev/null || { echo "STOP scp"; exit 1; }
"$S/ps.sh" <<PS
\$id = '$ID'; \$ps1 = "C:\Users\Public\\\$id.ps1"; \$txt = "C:\Users\Public\\\$id.txt"
\$u = \$env:USERNAME
\$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c powershell -NoProfile -ExecutionPolicy Bypass -File \$ps1 > \$txt 2>&1"
\$p = New-ScheduledTaskPrincipal -UserId \$u -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName \$id -Action \$a -Principal \$p | Out-Null
Start-ScheduledTask -TaskName \$id
for (\$i = 0; \$i -lt 90; \$i++) { Start-Sleep -Seconds 1; if ((Test-Path \$txt) -and (Get-ScheduledTask -TaskName \$id).State -eq 'Ready') { break } }
if (Test-Path \$txt) { Get-Content -LiteralPath \$txt }
Unregister-ScheduledTask -TaskName \$id -Confirm:\$false -ErrorAction SilentlyContinue
Remove-Item -LiteralPath \$ps1, \$txt -Force -ErrorAction SilentlyContinue
PS
