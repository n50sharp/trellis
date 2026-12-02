# Trellis UIA helper (R75-8). One long-lived process in the owner's desktop session (session 1): the UI Automation layer of
# the desktop source. It connects OUT to the Trellis aux on 127.0.0.1:<Port>, proves itself with a one-use token, then answers
# one JSON request per line. Fixed file, no script text is generated at run time (spike section 6: a fixed, signed file looks
# less like macro or keylogger behaviour to an active AV than inline generated code). PowerShell 5.1, in-box assemblies only.
# Spike basis: docs/spikes/r75-uia-spike.md. Acts only through UIA patterns; the one use of SendKeys is closing the scratch tab
# the op opened itself (the Close Tab button exists in the UIA tree only while the pointer hovers it).
param([Parameter(Mandatory)][int]$Port, [string]$TokenFile = '', [string]$Token = '')
$ErrorActionPreference = 'Stop'
if (-not $Token -and $TokenFile) { $Token = (Get-Content -Raw -Path $TokenFile).Trim(); Remove-Item -Path $TokenFile -ErrorAction SilentlyContinue }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Drawing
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

# R100a (v0.11.5): the pictures of a window. user32 only, no input is sent: PrintWindow asks the window to paint itself.
if (-not ('TrellisUiaShotNative' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class TrellisUiaShotNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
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

# R81 (v0.11.2): start an app in THIS session (the owner's) and find its new window. Fixed text, no generated script. Never
# -Verb RunAs: a built-in is one bare .exe name from the Windows folder, an installed app is one Start
# menu AppID handed to explorer.exe (shell:AppsFolder\<AppID>). Trellis (launch.ts) has already refused shells and system tools;
# the same names are refused here again so a bad request cannot get around it.
$script:launchRefused = @('cmd', 'powershell', 'pwsh', 'wt', 'wscript', 'cscript', 'mshta', 'regedit', 'reg', 'rundll32', 'msiexec', 'mmc', 'taskmgr', 'control', 'powershell_ise', 'conhost', 'bash', 'wsl')
function LaunchRefused([string]$leaf) {
  $b = ([System.IO.Path]::GetFileNameWithoutExtension($leaf)).ToLowerInvariant()
  ($script:launchRefused -contains $b) -or ($leaf -match '(?i)\.(bat|cmd|ps1|vbs|js|msi)$')
}
# R98: one argument as the Windows command line wants it (quoted when it has a space or quote; backslashes before a quote doubled)
function ArgQuote([string]$a) {
  if ($a -ne '' -and $a -notmatch '[\s"]') { return $a }
  '"' + ([regex]::Replace($a, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
function ParentOf([int]$id) { try { [int](Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop).ParentProcessId } catch { 0 } }
function WindowSet { $h = @{}; foreach ($w in (TopWindows)) { try { if ($w.Current.Name) { $h[[string]$w.Current.NativeWindowHandle] = $w } } catch { } }; $h }
function LaunchApp($p) {
  $exe = [string]$p.exe; $appId = [string]$p.appId; $hint = ([string]$p.title).ToLowerInvariant(); $proc = $null; $base = ''
  $before = WindowSet
  if ($exe -match '^(?:[A-Za-z]:[\\/]|\\\\)') {
    # R98: a full program path with arguments (a command line). Shells and system tools are refused by file name; never elevated.
    if ($exe -match '[<>|*?"]' -or $exe -match '(^|[\\/])\.\.([\\/]|$)') { UiaErr 'uia_not_supported' 'that program path has characters Trellis does not pass on' }
    if ($exe -notmatch '(?i)\.exe$') { UiaErr 'uia_not_supported' 'a program to start must be a .exe file' }
    if (LaunchRefused ([System.IO.Path]::GetFileName($exe))) { UiaErr 'uia_not_supported' ('Trellis does not start ' + [System.IO.Path]::GetFileName($exe) + ': shells and system tools are not allowed') }
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { UiaErr 'uia_failed' "$exe is not on this machine" }
    $line = (@(foreach ($a in @($p.args)) { ArgQuote ([string]$a) }) -join ' ')
    $base = [System.IO.Path]::GetFileNameWithoutExtension($exe).ToLowerInvariant()
    $proc = if ($line) { Start-Process -FilePath $exe -ArgumentList $line -PassThru } else { Start-Process -FilePath $exe -PassThru }
  } elseif ($exe) {
    if ($exe -notmatch '^[A-Za-z0-9_.-]{1,40}\.exe$') { UiaErr 'uia_not_supported' 'a built-in app is started by its plain file name' }
    if (LaunchRefused $exe) { UiaErr 'uia_not_supported' "Trellis does not start ${exe}: shells and system tools are not allowed" }
    $path = Join-Path (Join-Path $env:SystemRoot 'System32') $exe
    if (-not (Test-Path -LiteralPath $path)) { $path = Join-Path $env:SystemRoot $exe }
    if (-not (Test-Path -LiteralPath $path)) { UiaErr 'uia_failed' "$exe is not on this machine" }
    $base = [System.IO.Path]::GetFileNameWithoutExtension($exe).ToLowerInvariant()
    $proc = Start-Process -FilePath $path -PassThru
  } elseif ($appId) {
    if ($appId -notmatch '^[A-Za-z0-9_.!{}()\\/:+&, -]{1,260}$') { UiaErr 'uia_not_supported' 'that Start menu id has characters Trellis does not pass on' }
    if (LaunchRefused ($appId -replace '^.*[\\/!]', '')) { UiaErr 'uia_not_supported' 'Trellis does not start that app: shells and system tools are not allowed' }
    & (Join-Path $env:SystemRoot 'explorer.exe') ('shell:AppsFolder\' + $appId)
  } else { UiaErr 'uia_failed' 'launch needs an exe or an appId' }
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while ([DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 300
    $now = WindowSet; $best = $null; $rank = 99
    foreach ($k in $now.Keys) {
      if ($before.ContainsKey($k)) { continue }
      $c = $now[$k].Current; $r = 9
      # a UWP app (Calculator) is shown by ApplicationFrameHost, so its pid is not the started one: the title decides
      if ($proc -and $c.ProcessId -eq $proc.Id) { $r = 0 }
      elseif ($proc -and $base -and (ParentOf $c.ProcessId) -eq $proc.Id) { $r = 1 }   # R98: msedge_proxy.exe hands off to msedge.exe, a child, and exits
      elseif ($hint -and $c.Name.ToLowerInvariant().Contains($hint)) { $r = 1 }
      elseif ($base) { $pn = ''; try { $pn = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName.ToLowerInvariant() } catch { }; if ($pn -eq $base) { $r = 2 } elseif ($base -eq 'explorer' -and $c.ClassName -eq 'CabinetWClass') { $r = 2 } }
      if ($r -lt $rank) { $rank = $r; $best = $now[$k] }
    }
    if ($best) { return (WinInfo $best) }
  }
  UiaErr 'uia_no_window' 'started, but no window appeared in 15 s (it may be asking for administrator rights on the screen)'
}

# R100a (v0.11.5): one JPEG of a window, for the canvas and for the agent. Read only: the window is never moved, restored or
# focused. PrintWindow with PW_RENDERFULLCONTENT (flag 2) paints Edge/Chromium and other GPU windows too; when it returns 0 the
# answer is the error 'this window cannot be pictured' (D62: there is no screen-copy fallback, it would show other windows). Scaled down to at most $maxW pixels wide, then encoded as JPEG.
function Shot([string]$handle, [int]$maxW, [int]$quality) {
  [void](FindWin $handle)
  $h = [IntPtr][int64]$handle
  if (-not [TrellisUiaShotNative]::IsWindow($h)) { UiaErr 'uia_no_window' "window $handle is gone" }
  if ([TrellisUiaShotNative]::IsIconic($h)) { UiaErr 'uia_failed' 'the window is minimised; restore it on the machine to see it' }
  $rc = New-Object 'TrellisUiaShotNative+RECT'
  if (-not [TrellisUiaShotNative]::GetWindowRect($h, [ref]$rc)) { UiaErr 'uia_failed' 'could not read the window size' }
  $w = $rc.Right - $rc.Left; $hh = $rc.Bottom - $rc.Top
  if ($w -lt 8 -or $hh -lt 8 -or $w -gt 16384 -or $hh -gt 16384) { UiaErr 'uia_failed' "the window has no usable size ($w x $hh)" }
  if ($maxW -lt 64) { $maxW = 64 }; if ($maxW -gt 2560) { $maxW = 2560 }
  if ($quality -lt 5) { $quality = 5 }; if ($quality -gt 95) { $quality = 95 }
  $full = New-Object System.Drawing.Bitmap($w, $hh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $g = [System.Drawing.Graphics]::FromImage($full)
    try {
      $dc = $g.GetHdc(); $ok = $false
      try { $ok = [TrellisUiaShotNative]::PrintWindow($h, $dc, 2) } finally { $g.ReleaseHdc($dc) }
      # D62 (privacy): never copy the screen. Whatever is on top of that spot belongs to the owner and is another window.
      if (-not $ok) { UiaErr 'uia_failed' 'this window cannot be pictured' }
    } finally { $g.Dispose() }
    $tw = [Math]::Min($w, $maxW); $th = [int][Math]::Max(1, [Math]::Round($hh * $tw / $w))
    $out = New-Object System.Drawing.Bitmap($tw, $th, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
      $g2 = [System.Drawing.Graphics]::FromImage($out)
      try { $g2.Clear([System.Drawing.Color]::White); $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $g2.DrawImage($full, 0, 0, $tw, $th) } finally { $g2.Dispose() }
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
      $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)
      $ms = New-Object System.IO.MemoryStream
      try { $out.Save($ms, $codec, $ep); return [ordered]@{ jpeg = [Convert]::ToBase64String($ms.ToArray()); w = $tw; h = $th } } finally { $ms.Dispose() }
    } finally { $out.Dispose() }
  } finally { $full.Dispose() }
}

function Handle($req) {
  $p = $req.p
  switch ($req.m) {
    'ping' { return [ordered]@{ pid = $PID; session = (Get-Process -Id $PID).SessionId; user = $env:USERNAME; elevated = ([TrellisUiaNative]::Elevated($PID) -eq 1); version = 1 } }
    'windows' { return @(foreach ($w in (TopWindows)) { if ($w.Current.Name -or $w.Current.ClassName) { WinInfo $w } }) }
    'snapshot' { $w = FindWin ([string]$p.handle); return Snap $w ([int]($(if ($p.maxNodes) { $p.maxNodes } else { 500 }))) ([int]($(if ($p.maxDepth) { $p.maxDepth } else { 24 }))) }
    'apps' { return ,@(Get-StartApps | Sort-Object Name | ForEach-Object { [ordered]@{ name = [string]$_.Name; appId = [string]$_.AppID } }) }
    'launch' { return (LaunchApp $p) }
    'capture' { return (Shot ([string]$p.handle) ([int]($(if ($p.maxW) { $p.maxW } else { 1280 }))) ([int]($(if ($p.quality) { $p.quality } else { 70 })))) }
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
