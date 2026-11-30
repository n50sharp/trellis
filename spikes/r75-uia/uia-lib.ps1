# R75-7 spike: UIA helpers. PowerShell 5.1, System.Windows.Automation only (in-box).
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$script:UIA = [System.Windows.Automation.AutomationElement]
$uiaAsm = $script:UIA.Assembly.Location
$typesAsm = [System.Windows.Automation.ControlType].Assembly.Location
$wbAsm = [System.Windows.Rect].Assembly.Location
# Events arrive on UIA worker threads; a PowerShell scriptblock cannot run there, so the handlers are compiled C#
# that only enqueue strings. PowerShell drains the queue.
if (-not ('UiaRecorder' -as [type])) {
Add-Type -ReferencedAssemblies $uiaAsm,$typesAsm,$wbAsm -TypeDefinition @'
using System; using System.Collections.Concurrent; using System.Windows.Automation;
public class UiaRecorder {
  public ConcurrentQueue<string> Q = new ConcurrentQueue<string>();
  static string D(object s) {
    try { var e = (AutomationElement)s;
      return e.Current.ControlType.ProgrammaticName.Replace("ControlType.","") + "|" + e.Current.AutomationId + "|" + e.Current.Name + "|pid=" + e.Current.ProcessId;
    } catch (Exception x) { return "?|" + x.GetType().Name; } }
  static string T() { return DateTime.UtcNow.ToString("HH:mm:ss.fff"); }
  public void Start(AutomationElement root) {
    Automation.AddAutomationEventHandler(InvokePattern.InvokedEvent, root, TreeScope.Subtree,
      (s, a) => Q.Enqueue(T() + "\tinvoke\t" + D(s)));
    Automation.AddAutomationEventHandler(SelectionItemPattern.ElementSelectedEvent, root, TreeScope.Subtree,
      (s, a) => Q.Enqueue(T() + "\tselected\t" + D(s)));
    Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, root, TreeScope.Subtree,
      (s, a) => Q.Enqueue(T() + "\ttextchanged\t" + D(s)));
    Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree,
      (s, a) => Q.Enqueue(T() + "\tprop:" + a.Property.ProgrammaticName.Replace("AutomationElementIdentifiers.","") + "\t" + D(s) + "\tnew=" + a.NewValue),
      ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, AutomationElement.NameProperty, ExpandCollapsePattern.ExpandCollapseStateProperty);
    Automation.AddAutomationFocusChangedEventHandler((s, a) => Q.Enqueue(T() + "\tfocus\t" + D(s)));
  }
  public void Stop() { Automation.RemoveAllEventHandlers(); }
}
'@
}

function Get-TopWindows { # all top-level windows the current desktop can see
  $root = $script:UIA::RootElement
  $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
}
function Find-Window([string]$NameLike, [string]$ClassName, [int[]]$ExcludeHandles = @()) {
  foreach ($w in (Get-TopWindows)) {
    $h = $w.Current.NativeWindowHandle
    if ($ExcludeHandles -contains $h) { continue }
    if ($ClassName -and $w.Current.ClassName -ne $ClassName) { continue }
    if ($NameLike -and $w.Current.Name -notlike $NameLike) { continue }
    return $w
  }
}
function Wait-Window([scriptblock]$Finder, [int]$Seconds = 20) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) { $w = & $Finder; if ($w) { return $w }; Start-Sleep -Milliseconds 300 }
}
function Get-Patterns($el) { try { ($el.GetSupportedPatterns() | % { $_.ProgrammaticName -replace 'Identifiers.Pattern$','' -replace 'PatternIdentifiers.Pattern$','' }) -join ',' } catch { '' } }

# Snapshot = rung 2 for desktop apps: refs + role + name + automation id + supported patterns.
function Get-UiaSnapshot($Root, [int]$MaxDepth = 8, [int]$MaxNodes = 400, [switch]$Redact) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $script:n = 0; $out = New-Object System.Collections.ArrayList
  function Walk($el, $depth, $inItem) {
    if ($script:n -ge $MaxNodes -or $depth -gt $MaxDepth) { return }
    try { $c = $el.Current } catch { return }; $script:n++
    $r = $c.BoundingRectangle
    [void]$out.Add([ordered]@{ ref = "e$($script:n)"; depth = $depth; type = $c.ControlType.ProgrammaticName.Replace('ControlType.','');
      name = $(if ($Redact -and $c.Name -and ($inItem -or $depth -eq 0 -or $c.ControlType.ProgrammaticName -match 'TabItem|ListItem|DataItem')) { '<redacted>' } else { $c.Name }); id = $c.AutomationId; cls = $c.ClassName; enabled = $c.IsEnabled; offscreen = $c.IsOffscreen;
      patterns = (Get-Patterns $el); rect = if ($r.IsEmpty) { '' } else { "$([int]$r.X),$([int]$r.Y),$([int]$r.Width),$([int]$r.Height)" } })
    $k = try { $walker.GetFirstChild($el) } catch { $null }   # UWP trees throw 'Unrecognized error' on elements that vanish mid-walk
    $ii = $inItem -or ($c.ControlType.ProgrammaticName -match 'TabItem|ListItem|DataItem')
    while ($k) { Walk $k ($depth + 1) $ii; $k = try { $walker.GetNextSibling($k) } catch { $null } }
  }
  Walk $Root 0 $false
  $out
}

# Op format (R75-8 would store this as ops/<op>.json, kind "uia"). One step = locate by (id | name+type) under the window, then a pattern verb.
function Find-Step($Win, $Step) {
  $S = [System.Windows.Automation.TreeScope]::Descendants
  $conds = @()
  if ($Step.id)   { $conds += [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, [string]$Step.id) }
  if ($Step.name) { $conds += [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, [string]$Step.name) }
  if ($Step.type) { $ct = [System.Windows.Automation.ControlType]::($Step.type); $conds += [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]$ct) }
  if ($Step.cls)  { $conds += [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, [string]$Step.cls) }
  $cond = if ($conds.Count -eq 1) { $conds[0] } else { [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]$conds) }
  $Win.FindFirst($S, $cond)
}
function Invoke-UiaStep($Win, $Step, $Args2) {
  $el = Find-Step $Win $Step
  if (-not $el) { throw "element not found: $($Step | ConvertTo-Json -Compress)" }
  switch ($Step.verb) {
    'invoke' { $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $null }
    'toggle' { $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); $null }
    'select' { $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); $null }
    'expand' { $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand(); $null }
    'setvalue' { $v = $Args2[$Step.arg]; $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue([string]$v); $null }
    'readvalue' { $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value }
    'readtext' { $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1) }
    'readname' { $el.Current.Name }
    'focus'  { $el.SetFocus(); $null }
    default  { throw "unknown verb $($Step.verb)" }
  }
}
# Replay a whole op: returns the value of the last step that read something.
function Invoke-UiaOp($Win, $Op, $OpArgs, [int]$DefaultSettleMs = 350) {
  $result = $null
  foreach ($s0 in $Op.steps) {
    # a step may expand over the characters of an argument: {"foreach_char":"a","id":"num{c}Button","verb":"invoke"}
    $expanded = @(if ($s0.foreach_char) { foreach ($ch in ([string]$OpArgs[$s0.foreach_char]).ToCharArray()) { $c = $s0.PSObject.Copy(); $c.id = $s0.id.Replace('{c}', [string]$ch); $c } } else { $s0 })
    foreach ($s in $expanded) {
      $r = Invoke-UiaStep $Win $s $OpArgs
      if ($null -ne $r) { $result = $r }
      # XAML apps (Calculator) drop or reorder Invokes sent faster than ~300 ms apart (150 ms gave 'Display is 1' for 2+3), so every step settles.
      Start-Sleep -Milliseconds $(if ($s.settle) { $s.settle } else { $DefaultSettleMs })
    }
  }
  $result
}
function Close-Window($Win) { try { $Win.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close() } catch { "close failed: $_" } }
function Dump-Recorder($Rec) { $l = @(); $s = $null; while ($Rec.Q.TryDequeue([ref]$s)) { $l += $s }; $l }

function Find-ByType($Win, [string]$Type) {
  $Win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::($Type)))
}
