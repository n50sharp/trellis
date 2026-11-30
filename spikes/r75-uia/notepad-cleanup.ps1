# Removes the leftover "replayed op 42" draft tab that a first, buggy run of notepad.ps1 left in the owner's restored Notepad session.
. "$PSScriptRoot\uia-lib.ps1"
Add-Type -AssemblyName System.Windows.Forms
$A = [System.Windows.Automation.AutomationElement]; $TS = [System.Windows.Automation.TreeScope]
$before = @(Get-TopWindows | ? { $_.Current.Name -like '*Notepad*' } | % { $_.Current.NativeWindowHandle })
Start-Process notepad.exe
$win = Wait-Window { Find-Window -NameLike '*Notepad*' -ExcludeHandles $before } 20
Start-Sleep 2
try {
  $target = $null
  foreach ($t in $win.FindAll($TS::Descendants, [System.Windows.Automation.PropertyCondition]::new($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem))) { if ($t.Current.Name -like 'replayed op 42*') { $target = $t } }
  if (-not $target) { 'no leftover tab found'; return }
  $target.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep -Milliseconds 700
  $doc = Find-ByType $win 'Document'
  $txt = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
  "selected tab text length: $($txt.Length)"
  if ($txt -notmatch '^replayed op 42') { 'ABORT: selected tab is not the leftover draft'; return }
  # No stable Close-Tab element in the UIA tree (it only exists on hover): Ctrl+W on the verified draft tab, focus is in its Document.
  $doc.SetFocus(); Start-Sleep -Milliseconds 300; [System.Windows.Forms.SendKeys]::SendWait('^w'); Start-Sleep -Milliseconds 900
  foreach ($w in (Get-TopWindows)) { $b = Find-Step $w @{ type = 'Button'; name = "Don't save" }; if ($b) { $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); "dismissed prompt with Don't save"; break } }
  Start-Sleep -Milliseconds 800
  $left = 0; foreach ($t in $win.FindAll($TS::Descendants, [System.Windows.Automation.PropertyCondition]::new($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem))) { if ($t.Current.Name -like 'replayed op 42*') { $left++ } }
  "leftover tabs remaining: $left"
} finally { if ($win) { Close-Window $win; Start-Sleep 1 } }
