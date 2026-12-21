$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $AE = [System.Windows.Automation.AutomationElement]
  $ws = $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  'total_top_level ' + $ws.Count
  foreach ($w in $ws) {
    try {
      $c = $w.Current; $pn = ''
      try { $pn = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch { }
      'W handle=' + $c.NativeWindowHandle + ' pid=' + $c.ProcessId + ' proc=' + $pn + ' class=' + $c.ClassName + ' title=[' + $c.Name + ']'
    } catch { }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
