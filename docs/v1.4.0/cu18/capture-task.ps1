# cu18 step 3 (runs on Ryzen): runs capture.mjs cases as SYSTEM (the TrellisBoot account) via a one-shot scheduled task, prints the files, removes everything.
# run-capture-system.sh replaces __NAME__ and copies the case list (label|model|effort|extra|userFile|systemFile|maxTok per line) to cases.txt. Read only; installs and restarts nothing.
$ProgressPreference="SilentlyContinue"; $d="D:\kheira-ci\cu18"; $n="cu18-capture"; $name="__NAME__"
$cases = Get-Content "$d\cases.txt" | Where-Object { $_ }
$bat = "$d\run.cmd"
$lines = foreach ($c in $cases) { $p = $c -split "\|"; $ex = $p[3].Replace('"','\"'); "`"C:\Program Files\Trellis\bin\node.exe`" $d\capture.mjs $d\$name $($p[0]) $($p[1]) $($p[2]) `"$ex`" $($p[4]) $($p[5]) $($p[6])" }
Set-Content -Path $bat -Value $lines -Encoding ASCII
try {
  $a=New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/d /c $bat > $d\task.log 2>&1" -WorkingDirectory "C:\ProgramData\Trellis\core"
  $p=New-ScheduledTaskPrincipal -UserId SYSTEM -LogonType ServiceAccount
  Register-ScheduledTask -TaskName $n -Action $a -Principal $p | Out-Null
  Start-ScheduledTask -TaskName $n
  for ($i=0; $i -lt 300; $i++) { Start-Sleep 1; if ((Get-ScheduledTask $n).State -eq "Ready") { break } }
  [Console]::OutputEncoding=[Text.Encoding]::UTF8
  Get-ChildItem "$d\$name" | % { "##### " + $_.Name; Get-Content $_.FullName -Encoding UTF8 }
  "##### task.log"; Get-Content "$d\task.log","$d\cases.txt" -EA SilentlyContinue
} finally {
  Unregister-ScheduledTask -TaskName $n -Confirm:$false
  Remove-Item -Recurse -Force "$d\$name","$bat","$d\task.log","$d\cases.txt" -EA SilentlyContinue
  "CLEAN task left: $([bool](Get-ScheduledTask $n -EA SilentlyContinue))"
}
