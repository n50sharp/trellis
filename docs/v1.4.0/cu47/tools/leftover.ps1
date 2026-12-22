# v1.4.0 cu47: the test tab a cut-off run left in Notepad (Ryzen only, in the owner's session). Sends no key and no mouse event: it only
# presses buttons through Windows' accessibility interface. "look" changes nothing. "close" closes the ONE tab named cu47-*, and nothing at
# all when the owner touched the machine in the last 5 minutes or the tab does not hold the probe's own text. Never prints another tab's name.
param([string]$mode = 'look')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class L47 { [StructLayout(LayoutKind.Sequential)] struct L { public uint c; public uint t; } [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref L l); public static uint Ms() { L l = new L(); l.c = 8; GetLastInputInfo(ref l); return unchecked((uint)Environment.TickCount - l.t); } }'
$A = [System.Windows.Automation.AutomationElement]; $T = [System.Windows.Automation.ControlType]; $sub = [System.Windows.Automation.TreeScope]::Descendants
function All($from, $type) { @($from.FindAll($sub, [System.Windows.Automation.PropertyCondition]::new($A::ControlTypeProperty, $type))) }
function Press($e) { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
try {
  $idle = [int]([L47]::Ms() / 1000); "owner idle $idle s"
  $hit = $null
  foreach ($p in @(Get-Process Notepad -ErrorAction SilentlyContinue)) {
    if ($p.MainWindowHandle -eq 0) { "pid $($p.Id): no window"; continue }
    $w = $A::FromHandle($p.MainWindowHandle); $tabs = All $w $T::TabItem; $mine = @($tabs | Where-Object { $_.Current.Name -like '*cu47-*' })
    "pid $($p.Id): $($tabs.Count) tabs, $($mine.Count) named cu47-*"
    if ($mine.Count -eq 1) { $hit = $mine[0]; $win = $w; $count = $tabs.Count }
  }
  if (-not $hit) { 'no test tab'; return }
  $selected = $hit.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
  $doc = (All $win $T::Document)[0]; $held = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(200).Trim()
  "test tab: [$($hit.Current.Name)], selected $selected$(if ($selected) { ", holds [$held]" })"
  if ($mode -ne 'close') { return }
  if ($idle -lt 300) { "IN USE: the owner touched the machine $idle s ago; nothing was closed"; return }
  if (-not $selected -or ($held -and $held -notlike 'cu47*')) { 'the test tab is not in front or holds something else: not touched'; return }
  $menu = @(All $win $T::MenuItem | Where-Object { $_.Current.AutomationId -eq 'File' })[0].GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern); $menu.Expand(); Start-Sleep -Milliseconds 700
  $own = [System.Windows.Automation.PropertyCondition]::new($A::ProcessIdProperty, $win.Current.ProcessId)   # the menu may be a window of its own
  $item = @($A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $own) | ForEach-Object { All $_ $T::MenuItem } | Where-Object { $_.Current.Name -match '^Close tab' })[0]
  if (-not $item -or -not $hit.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected) { $menu.Collapse(); 'no Close tab in the menu, or another tab came to the front: not touched'; return }
  Press $item; Start-Sleep -Milliseconds 1200
  $no = @(All $win $T::Button | Where-Object { $_.Current.Name -match '^Don.t save$' })[0]; if ($no) { Press $no; Start-Sleep -Milliseconds 1000 }
  $now = All $win $T::TabItem; "closed; tabs before $count, now $($now.Count), named cu47-*: $(@($now | Where-Object { $_.Current.Name -like '*cu47-*' }).Count)"
} catch { "FAILED: $($_.Exception.Message)" }
