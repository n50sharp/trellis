#!/bin/bash
# leftover.sh look|close: runs leftover.ps1 once on Ryzen, in the owner's session, by a one-off task.
set -eu
T=$(dirname "$(readlink -f "$0")"); O=$T/../../cu28/tools; D='C:\Users\Public\cu47-proof'; case "$1" in look | close) ;; *) exit 2 ;; esac
scp -q -o BatchMode=yes "$T/leftover.ps1" "ryzen:C:/Users/Public/cu47-proof/" 2>/dev/null
"$O/ps.sh" <<PS
\$ProgressPreference = 'SilentlyContinue'; \$id = 'cu47-left-$$'; \$txt = '$D\left-$$.txt'
"script in place: \$(Test-Path '$D\leftover.ps1')"
\$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c powershell -NoProfile -ExecutionPolicy Bypass -File $D\leftover.ps1 $1 > \$txt 2>&1"
Register-ScheduledTask -TaskName \$id -Action \$a -Principal (New-ScheduledTaskPrincipal -UserId \$env:USERNAME -LogonType Interactive -RunLevel Limited) | Out-Null
Start-ScheduledTask -TaskName \$id
for (\$i = 0; \$i -lt 120; \$i++) { Start-Sleep -Milliseconds 250; if ((Test-Path \$txt) -and (Get-ScheduledTask -TaskName \$id).State -eq 'Ready') { break } }
Get-Content -LiteralPath \$txt
Unregister-ScheduledTask -TaskName \$id -Confirm:\$false
"task left: \$(@(Get-ScheduledTask -TaskName 'cu47*' -ErrorAction SilentlyContinue).Count)"
PS
