# closes ONLY the top-level windows of these processes (notepad, CalculatorApp via ApplicationFrameHost title Calculator, EXCEL, googleearth) with WindowPattern.Close; reports what each did
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
function Tops { $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition) }
$want = @()
foreach ($w in (Tops)) {
  $c = $w.Current; $pn = ''; try { $pn = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch { }
  $ok = ($pn -in 'Notepad','EXCEL','googleearth') -or ($pn -eq 'ApplicationFrameHost' -and $c.Name -eq 'Calculator')
  if ($ok) { $want += ,@($w, $pn, $c.Name, $c.NativeWindowHandle, $c.ProcessId) }
}
foreach ($x in $want) {
  'closing ' + $x[1] + ' handle=' + $x[3] + ' pid=' + $x[4] + ' title=[' + $x[2] + ']'
  try { $x[0].GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close(); '  Close() sent' } catch { '  no WindowPattern/Close failed: ' + $_.Exception.Message }
}
Start-Sleep -Seconds 4
'after 4 s:'
foreach ($w in (Tops)) { $c = $w.Current; $pn = ''; try { $pn = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch { }
  if ($pn -in 'Notepad','EXCEL','googleearth','ApplicationFrameHost','CalculatorApp','mspaint') { '  W handle=' + $c.NativeWindowHandle + ' pid=' + $c.ProcessId + ' proc=' + $pn + ' class=' + $c.ClassName + ' title=[' + $c.Name + ']' } }
