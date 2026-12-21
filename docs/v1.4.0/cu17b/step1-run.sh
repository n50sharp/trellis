#!/bin/bash
# cu17b step 1: run step1-probe.mjs once on Ryzen as SYSTEM (the account of the TrellisBoot service) with Kheira's own
# node.exe, through a one-shot scheduled task that is removed again (the cu14a method). Installs and restarts nothing.
set -eu
cd "$(dirname "$0")"
ssh -o BatchMode=yes ryzen 'mkdir D:\kheira-ci\cu17b-step1' 2>/dev/null
scp -q -o BatchMode=yes step1-probe.mjs ryzen:D:/kheira-ci/cu17b-step1/probe.mjs 2>/dev/null
ps='$ProgressPreference="SilentlyContinue"; $d="D:\kheira-ci\cu17b-step1"; $n="cu17b-step1"
try {
  $a=New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/d /c `"`"C:\Program Files\Trellis\bin\node.exe`" $d\probe.mjs > $d\out.log 2>&1`"" -WorkingDirectory $d
  $p=New-ScheduledTaskPrincipal -UserId SYSTEM -LogonType ServiceAccount
  Register-ScheduledTask -TaskName $n -Action $a -Principal $p | Out-Null
  Start-ScheduledTask -TaskName $n
  for ($i=0; $i -lt 180; $i++) { Start-Sleep 1; if ((Get-ScheduledTask $n).State -eq "Ready") { break } }
  [Console]::OutputEncoding=[Text.Encoding]::UTF8
  Get-Content "$d\out.log" -Encoding UTF8
} finally {
  Unregister-ScheduledTask -TaskName $n -Confirm:$false
  Remove-Item -Recurse -Force $d
  "CLEAN task left: $([bool](Get-ScheduledTask $n -EA SilentlyContinue)) folder left: $(Test-Path $d)"
}'
ssh -o BatchMode=yes ryzen "powershell -NoProfile -EncodedCommand $(iconv -t UTF-16LE <<<"$ps" | base64 -w0)" 2>/dev/null | tr -d '\r'
