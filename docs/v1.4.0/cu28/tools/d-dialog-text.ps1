# D: the text of every top-level window titled 'Problem with Shortcut' (read only)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
Get-Date -Format o
foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
  try { $c = $w.Current } catch { continue }
  if ($c.Name -ne 'Problem with Shortcut') { continue }
  "WINDOW handle=$($c.NativeWindowHandle) pid=$($c.ProcessId) class=$($c.ClassName) title=[$($c.Name)]"
  foreach ($d in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) { try { $x = $d.Current; if ($x.Name) { "   " + $x.ControlType.ProgrammaticName.Replace('ControlType.','') + " [" + $x.Name + "]" } } catch { } }
}
