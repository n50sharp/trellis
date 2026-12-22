# polls every 0.7 s for 30 s: blender processes, new explorer.exe processes started with a shell:AppsFolder command line
$t0 = Get-Date; $seen = @{}
"start " + $t0.ToString('o')
while (((Get-Date) - $t0).TotalSeconds -lt 30) {
  $t = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
  $b = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'blender' })
  "t=$t blender_processes=" + $b.Count + $(if ($b.Count) { ' ' + (($b | ForEach-Object { "$($_.ProcessName)($($_.Id))" }) -join ',') })
  foreach ($e in (Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction SilentlyContinue)) { if (-not $seen[$e.ProcessId] -and $e.CommandLine -match 'AppsFolder') { $seen[$e.ProcessId] = 1; "t=$t NEW explorer pid=$($e.ProcessId) parent=$($e.ParentProcessId) cmd=" + $e.CommandLine } }
  Start-Sleep -Milliseconds 500
}
"end"
