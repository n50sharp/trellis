# H: force-close the test apps by program name (owner rule: Blender first and after); prints what was open and what is left
$n = @('blender','blender-launcher','notepad','CalculatorApp','Calculator','EXCEL','googleearth','mspaint','PaintApp')
Get-Date -Format o
$b = @(Get-Process -Name $n -ErrorAction SilentlyContinue)
if ($b) { 'was open: ' + (($b | ForEach-Object { $_.Name + '(' + $_.Id + ')' }) -join ', ') } else { 'was open: none' }
Stop-Process -Name $n -Force -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; $a = @(Get-Process -Name $n -ErrorAction SilentlyContinue); if (-not $a) { break } }
if ($a) { 'STILL OPEN: ' + (($a | ForEach-Object { $_.Name }) -join ', ') } else { 'now open: none' }
