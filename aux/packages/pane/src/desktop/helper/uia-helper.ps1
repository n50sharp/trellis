# Trellis UIA helper (R75-8). One long-lived process in the owner's desktop session (session 1): the UI Automation layer of
# the desktop source. It connects OUT to the Trellis aux on 127.0.0.1:<Port>, proves itself with a one-use token, then answers
# one JSON request per line. Fixed file, no script text is generated at run time (spike section 6: a fixed, signed file looks
# less like macro or keylogger behaviour to an active AV than inline generated code). PowerShell 5.1, in-box assemblies only.
# Spike basis: docs/spikes/r75-uia-spike.md. Acts only through UIA patterns; the one use of SendKeys is closing the scratch tab
# the op opened itself (the Close Tab button exists in the UIA tree only while the pointer hovers it).
param([Parameter(Mandatory)][int]$Port, [string]$TokenFile = '', [string]$Token = '')
$ErrorActionPreference = 'Stop'
if (-not $Token -and $TokenFile) { $Token = (Get-Content -Raw -Path $TokenFile).Trim(); Remove-Item -Path $TokenFile -ErrorAction SilentlyContinue }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms
$AE = [System.Windows.Automation.AutomationElement]
$uiaAsm = $AE.Assembly.Location; $typesAsm = [System.Windows.Automation.ControlType].Assembly.Location; $wbAsm = [System.Windows.Rect].Assembly.Location

if (-not ('TrellisUiaNative' -as [type])) {
Add-Type -ReferencedAssemblies $uiaAsm, $typesAsm, $wbAsm -TypeDefinition @'
using System; using System.Collections.Concurrent; using System.Runtime.InteropServices; using System.Text; using System.Windows.Automation;
public class TrellisUiaNative {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr tok, int cls, out int info, int len, out int ret);
  /// <summary>1 elevated, 0 not, -1 unknown (access denied reading the token of a process of another integrity).</summary>
  public static int Elevated(int pid) {
    IntPtr p = OpenProcess(0x1000, false, pid); if (p == IntPtr.Zero) return -1;
    try { IntPtr t; if (!OpenProcessToken(p, 8, out t)) return -1;
      try { int e; int r; if (!GetTokenInformation(t, 20, out e, 4, out r)) return -1; return e != 0 ? 1 : 0; } finally { CloseHandle(t); }
    } finally { CloseHandle(p); }
  }
}
public class TrellisUiaRec {
  public ConcurrentQueue<string> Q = new ConcurrentQueue<string>();
  static string J(string s) { if (s == null) return "\"\""; var b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"') b.Append("\\\""); else if (c == '\\') b.Append("\\\\"); else if (c < 32) b.Append("\\u" + ((int)c).ToString("x4")); else b.Append(c); }
    return b.Append('"').ToString(); }
  static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
  void Add(string kind, object src, string value, bool hasValue) {
    try { var e = (AutomationElement)src; var c = e.Current; bool pw = false;
      try { pw = c.IsPassword; } catch { }
      string rid = ""; try { rid = string.Join(".", e.GetRuntimeId()); } catch { }
      string v = pw ? null : value;
      Q.Enqueue("{\"t\":" + Now() + ",\"kind\":" + J(kind) + ",\"controlType\":" + J(c.ControlType.ProgrammaticName.Replace("ControlType.", "")) +
        ",\"automationId\":" + J(c.AutomationId) + ",\"name\":" + J(c.Name) + ",\"className\":" + J(c.ClassName) + ",\"runtimeId\":" + J(rid) +
        (hasValue && v != null ? ",\"value\":" + J(v) : "") + (pw ? ",\"password\":true" : "") + "}");
    } catch { }
  }
  public void Start(AutomationElement root) {
    Automation.AddAutomationEventHandler(InvokePattern.InvokedEvent, root, TreeScope.Subtree, (s, a) => Add("invoke", s, null, false));
    Automation.AddAutomationEventHandler(SelectionItemPattern.ElementSelectedEvent, root, TreeScope.Subtree, (s, a) => Add("select", s, null, false));
    Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, root, TreeScope.Subtree, (s, a) => Add("textchanged", s, null, false));
    Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree, (s, a) => {
      var p = a.Property.ProgrammaticName; var nv = a.NewValue == null ? null : a.NewValue.ToString();
      if (p.EndsWith("ValueProperty")) Add("value", s, nv, true);
      else if (p.EndsWith("ToggleStateProperty")) Add("toggle", s, null, false);
      else if (p.EndsWith("ExpandCollapseStateProperty")) Add("expand", s, null, false);
      else if (p.EndsWith("NameProperty")) Add("name", s, null, false);
    }, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, AutomationElement.NameProperty, ExpandCollapsePattern.ExpandCollapseStateProperty);
    Automation.AddAutomationFocusChangedEventHandler((s, a) => Add("focus", s, null, false));
  }
  public void Stop() { try { Automation.RemoveAllEventHandlers(); } catch { } }
}
'@
}

$script:cache = @{}      # handle -> @{ runtimeId -> element } from the last snapshot of that window
$script:rec = $null
$script:recId = $null

function UiaErr([string]$code, [string]$msg) { $e = New-Object System.Exception($msg); $e.Data['code'] = $code; throw $e }
function CtName($el) { $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '') }
function Rid($el) { try { ($el.GetRuntimeId() -join '.') } catch { '' } }
function Patterns($el) { try { @($el.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName -replace 'PatternIdentifiers.Pattern$', '' -replace 'Identifiers.Pattern$', '' }) } catch { @() } }
function WinInfo($w) {
  $c = $w.Current; $proc = ''
  try { $proc = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch { }
  [ordered]@{ handle = [string]$c.NativeWindowHandle; title = $c.Name; className = $c.ClassName; pid = $c.ProcessId; process = $proc }
}
function TopWindows { $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition) }
function FindWin([string]$handle) {
  foreach ($w in (TopWindows)) { if ([string]$w.Current.NativeWindowHandle -eq $handle) { return $w } }
  UiaErr 'uia_no_window' "window $handle is gone"
}
function Snap($win, [int]$maxNodes, [int]$maxDepth) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $nodes = New-Object System.Collections.ArrayList; $map = @{}; $script:n = 0; $script:trunc = $false
  function Walk($el, [int]$depth, [string]$parent) {
    if ($script:n -ge $maxNodes) { $script:trunc = $true; return }
    if ($depth -gt $maxDepth) { return }
    try { $c = $el.Current } catch { return }   # UWP trees throw 'Unrecognized error' on elements that vanish mid-walk
    $script:n++; $ref = "e$($script:n)"; $rid = Rid $el
    $pats = Patterns $el; $ct = $c.ControlType.ProgrammaticName.Replace('ControlType.', '')
    $o = [ordered]@{ ref = $ref; runtimeId = $rid; depth = $depth; controlType = $ct; name = $c.Name; automationId = $c.AutomationId; className = $c.ClassName; enabled = $c.IsEnabled; offscreen = $c.IsOffscreen; patterns = @($pats) }
    if ($parent) { $o['parent'] = $parent }
    $r = $c.BoundingRectangle; if (-not $r.IsEmpty) { $o['rect'] = [ordered]@{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
    if ($pats -contains 'SelectionItem') { try { $o['selected'] = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { } }
    try { if ($c.IsPassword) { $o['password'] = $true } } catch { }
    [void]$nodes.Add($o); $map[$rid] = $el
    $k = try { $walker.GetFirstChild($el) } catch { $null }
    while ($k) { Walk $k ($depth + 1) $ref; $k = try { $walker.GetNextSibling($k) } catch { $null } }
  }
  Walk $win 0 ''
  $script:cache[[string]$win.Current.NativeWindowHandle] = $map
  [ordered]@{ window = (WinInfo $win); nodes = @($nodes); truncated = $script:trunc }
}
function Elem([string]$handle, [string]$rid) {
  $m = $script:cache[$handle]; if ($m -and $m.ContainsKey($rid)) { $el = $m[$rid]; try { [void]$el.Current.Name; return $el } catch { UiaErr 'uia_stale' 'the element is gone' } }
  UiaErr 'uia_stale' 'the element is not in the last snapshot of this window'
}
function Pat($el, $pattern, [string]$label) { try { $el.GetCurrentPattern($pattern) } catch { UiaErr 'uia_not_supported' "$(CtName $el) does not support $label" } }
function Act($el, [string]$verb, $value) {
  switch ($verb) {
    'invoke'   { (Pat $el ([System.Windows.Automation.InvokePattern]::Pattern) 'Invoke').Invoke() }
    'toggle'   { (Pat $el ([System.Windows.Automation.TogglePattern]::Pattern) 'Toggle').Toggle() }
    'select'   { (Pat $el ([System.Windows.Automation.SelectionItemPattern]::Pattern) 'SelectionItem').Select() }
    'expand'   { (Pat $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern) 'ExpandCollapse').Expand() }
    'collapse' { (Pat $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern) 'ExpandCollapse').Collapse() }
    'focus'    { try { $el.SetFocus() } catch { UiaErr 'uia_not_supported' 'the element cannot receive focus' } }
    'setvalue' { (Pat $el ([System.Windows.Automation.ValuePattern]::Pattern) 'Value').SetValue([string]$value) }
    default    { UiaErr 'uia_failed' "unknown verb $verb" }
  }
}
function ReadOf($el, [string]$what) {
  switch ($what) {
    'Name'  { $el.Current.Name }
    'Value' { (Pat $el ([System.Windows.Automation.ValuePattern]::Pattern) 'Value').Current.Value }
    'Text'  { (Pat $el ([System.Windows.Automation.TextPattern]::Pattern) 'Text').DocumentRange.GetText(-1) }
    default { UiaErr 'uia_failed' "unknown read $what" }
  }
}
function CloseCreated($win, $el) {
  $ct = CtName $el
  if ($ct -eq 'Window') { (Pat $el ([System.Windows.Automation.WindowPattern]::Pattern) 'Window').Close(); return }
  if ($ct -ne 'TabItem') { UiaErr 'uia_not_supported' "only a scratch tab or window is closed, not a $ct" }
  $sel = Pat $el ([System.Windows.Automation.SelectionItemPattern]::Pattern) 'SelectionItem'
  $sel.Select(); Start-Sleep -Milliseconds 250
  try { $win.SetFocus() } catch { }
  [System.Windows.Forms.SendKeys]::SendWait('^w')
  # an unsaved scratch tab asks to save: decline
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 250
    $b = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.PropertyCondition]::new($AE::NameProperty, "Don't save"))
    if ($b) { $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return }
    try { [void]$el.Current.Name } catch { return }   # the tab is gone without a prompt
  }
}

function Handle($req) {
  $p = $req.p
  switch ($req.m) {
    'ping' { return [ordered]@{ pid = $PID; session = (Get-Process -Id $PID).SessionId; user = $env:USERNAME; elevated = ([TrellisUiaNative]::Elevated($PID) -eq 1); version = 1 } }
    'windows' { return @(foreach ($w in (TopWindows)) { if ($w.Current.Name -or $w.Current.ClassName) { WinInfo $w } }) }
    'snapshot' { $w = FindWin ([string]$p.handle); return Snap $w ([int]($(if ($p.maxNodes) { $p.maxNodes } else { 500 }))) ([int]($(if ($p.maxDepth) { $p.maxDepth } else { 24 }))) }
    'isElevated' { $w = FindWin ([string]$p.handle); $e = [TrellisUiaNative]::Elevated([int]$w.Current.ProcessId); if ($e -eq -1) { return $null } else { return ($e -eq 1) } }
    'act' { $el = Elem ([string]$p.handle) ([string]$p.runtimeId); Act $el ([string]$p.verb) $p.value; return $null }
    'read' { $el = Elem ([string]$p.handle) ([string]$p.runtimeId); return [string](ReadOf $el ([string]$p.what)) }
    'closeCreated' { $w = FindWin ([string]$p.handle); $el = Elem ([string]$p.handle) ([string]$p.runtimeId); CloseCreated $w $el; return $null }
    'recordStart' {
      if ($script:rec) { $script:rec.Stop() }
      $w = FindWin ([string]$p.handle); $script:rec = New-Object TrellisUiaRec; $script:recId = [string]$p.rec; $script:rec.Start($w); return $null
    }
    'recordStop' { if ($script:rec) { $script:rec.Stop(); $script:rec = $null; $script:recId = $null }; return $null }
    'quit' { $script:quit = $true; return $null }
    default { UiaErr 'uia_failed' "unknown method $($req.m)" }
  }
}

$client = New-Object System.Net.Sockets.TcpClient('127.0.0.1', $Port)
$stream = $client.GetStream()
$reader = New-Object System.IO.StreamReader($stream, (New-Object System.Text.UTF8Encoding($false)))
$writer = New-Object System.IO.StreamWriter($stream, (New-Object System.Text.UTF8Encoding($false))); $writer.AutoFlush = $true; $writer.NewLine = "`n"
function Send($obj) { $writer.WriteLine((ConvertTo-Json -InputObject $obj -Compress -Depth 12)) }
Send ([ordered]@{ hello = $true; token = $Token; pid = $PID; session = (Get-Process -Id $PID).SessionId; user = $env:USERNAME; elevated = ([TrellisUiaNative]::Elevated($PID) -eq 1) })
$script:quit = $false
$pending = $reader.ReadLineAsync()
while (-not $script:quit) {
  if ($pending.Wait(100)) {
    $line = $pending.Result
    if ($null -eq $line) { break }
    $pending = $reader.ReadLineAsync()
    $id = $null
    try {
      $req = $line | ConvertFrom-Json; $id = $req.id
      $res = Handle $req
      Send ([ordered]@{ id = $id; ok = $true; r = $res })
    } catch {
      $code = 'uia_failed'; $ex = $_.Exception
      if ($ex.Data -and $ex.Data['code']) { $code = [string]$ex.Data['code'] }
      elseif ($ex -is [System.Windows.Automation.ElementNotAvailableException] -or $ex.GetType().Name -eq 'ElementNotAvailableException') { $code = 'uia_stale' }
      elseif ($ex -is [System.InvalidOperationException]) { $code = 'uia_not_supported' }
      Send ([ordered]@{ id = $id; ok = $false; e = [ordered]@{ code = $code; message = $ex.Message } })
    }
  }
  if ($script:rec) { $s = $null; while ($script:rec.Q.TryDequeue([ref]$s)) { $writer.WriteLine('{"ev":' + $s + ',"rec":' + (ConvertTo-Json -InputObject $script:recId -Compress) + '}') } }
}
if ($script:rec) { $script:rec.Stop() }
try { $client.Close() } catch { }
