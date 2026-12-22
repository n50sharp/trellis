# K: close ONLY the File Explorer 'Documents' window that the hand test I (explorer shell:AppsFolder\<5.3 AppID>) opened, by WindowPattern.Close
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
Get-Date -Format o
foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
  try { $c = $w.Current } catch { continue }
  if ($c.ClassName -eq 'CabinetWClass' -and $c.Name -eq 'Documents - File Explorer' -and $c.NativeWindowHandle -eq 13371562) { "closing handle=$($c.NativeWindowHandle) pid=$($c.ProcessId) title=[$($c.Name)]"; $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close() }
}
Start-Sleep -Seconds 2
"explorer windows left (not the shell): " + @(Get-Process explorer | Where-Object { $_.MainWindowTitle }).Count
foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) { try { $c = $w.Current; if ($c.ClassName -eq 'CabinetWClass') { "  still: handle=$($c.NativeWindowHandle) [$($c.Name)]" } } catch { } }
