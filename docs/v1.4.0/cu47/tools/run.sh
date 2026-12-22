#!/bin/bash
# run.sh <helper.ps1> <notepad|box> "<variant> <variant> ..." [times] [text]: one part of the cu47 probe on Ryzen, in the owner's session by a
# one-off task. The variants take turns in ONE window. RAW=1 sends the helper file as it is (its own code only: variant "asis").
# run.sh clean: removes the proof folder.
set -eu
T=$(dirname "$(readlink -f "$0")"); O=$T/../../cu28/tools; D='C:\Users\Public\cu47-proof'
if [ "$1" = clean ]; then "$O/ps.sh" <<<"Remove-Item -LiteralPath '$D' -Recurse -Force; 'left: ' + (Test-Path '$D')"; exit; fi
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
if [ "${RAW:-}" ]; then cp "$1" "$W/uia-helper.ps1"; else python3 "$T/variant.py" "$1" "$W/uia-helper.ps1"; fi
cp "$T/probe.ps1" "$T/form.ps1" "$W/"
printf '%s\n' "$2" "$3" "${4:-20}" "${5:-cu47 live proof}" >"$W/job.txt"
# one keyboard focus: never two parts at once
busy=$("$O/ps.sh" <<<"for (\$i = 0; \$i -lt 60 -and @(Get-ScheduledTask -TaskName 'cu47-run*' -ErrorAction SilentlyContinue | Where-Object State -eq 'Running').Count; \$i++) { Start-Sleep -Milliseconds 500 }; if (\$i -eq 60) { 'busy' } else { 'free' }")
[ "$busy" = free ] || { echo "another part still runs ($busy): nothing was started"; exit 1; }
"$O/ps.sh" <<<"New-Item -ItemType Directory -Force -Path '$D' | Out-Null; 'folder ready'"
scp -q -o BatchMode=yes "$W"/* "ryzen:C:/Users/Public/cu47-proof/" 2>/dev/null
"$O/ps.sh" <<PS
\$ProgressPreference = 'SilentlyContinue'; \$id = 'cu47-run-$$'; \$txt = '$D\out-$$.txt'
\$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c powershell -NoProfile -ExecutionPolicy Bypass -File $D\probe.ps1 > \$txt 2>&1"
Register-ScheduledTask -TaskName \$id -Action \$a -Principal (New-ScheduledTaskPrincipal -UserId \$env:USERNAME -LogonType Interactive -RunLevel Limited) | Out-Null
Start-ScheduledTask -TaskName \$id
for (\$i = 0; \$i -lt 440; \$i++) { Start-Sleep -Milliseconds 250; if ((Test-Path \$txt) -and (Get-ScheduledTask -TaskName \$id).State -eq 'Ready') { break } }
Get-Content -LiteralPath \$txt
if ((Get-ScheduledTask -TaskName \$id).State -ne 'Ready') { 'STILL RUNNING after 110 s' }
Unregister-ScheduledTask -TaskName \$id -Confirm:\$false -ErrorAction SilentlyContinue
PS
