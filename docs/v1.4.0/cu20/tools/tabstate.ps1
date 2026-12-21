Get-Date -Format o
$d = Get-ChildItem "$env:LOCALAPPDATA\Packages" -Directory -Filter 'Microsoft.WindowsNotepad_*' -ErrorAction SilentlyContinue
foreach ($x in $d) { 'package ' + $x.Name; foreach ($sub in 'LocalState\TabState','LocalState\WindowState','LocalState') { $p = Join-Path $x.FullName $sub; if (Test-Path $p) { '  dir ' + $sub; Get-ChildItem $p -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | ForEach-Object { '    ' + $_.Name + '  ' + $_.Length + ' bytes  ' + $_.LastWriteTime.ToString('o') } } } }
