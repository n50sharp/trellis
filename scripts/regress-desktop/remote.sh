#!/bin/bash
# v1.4.0 cu12a/cu21 desktop regression: the few ssh steps on the test machine (Ryzen only). It touches nothing but its own scratch
# folder (a name that starts with regress-desktop-), one regress-desktop-ui-* task and its two files per window step (all removed again),
# the windows this run opened, and, for forceclose, the five test apps; it installs nothing and never starts or stops a service.
#   remote.sh apps                  can open-app start each regression app, by open-app's own rule: "<app> yes", "<app> NOT INSTALLED" or
#                                   "<app> NOT FOUND BY OPEN-APP: <exe>" per line (notepad calculator paint earth excel; read only)
#   remote.sh forceclose [app...]   end these apps by program name, all five without a name (owner, 21 Dec 2026: before any run). Unsaved text is
#                                   discarded, never saved. Prints "was open: ..." and "now open: none"; exit 1 and "STILL OPEN: ..." if one stays
#   remote.sh mkscratch <dir>       make the scratch folder
#   remote.sh put <file> <dir>      copy one local file into the scratch folder
#   remote.sh get <path> <file>     copy one file out of the scratch folder to this machine
#   remote.sh exists <path>         "yes" or "no" (read only)
#   remote.sh rmscratch <dir>       remove the scratch folder (only a regress-desktop-* folder)
# The next ones run in the owner's session (a one-off /IT scheduled task, docs/spikes/r75-uia-spike.md; a shell over ssh sees an empty
# desktop) with UI Automation: no mouse, no keys. They print "ok" and then their lines; any failure is a STOP line and exit 1.
#   remote.sh windows               the five apps' windows: W handle=<n> pid=<n> proc=<name> class=<class> title=[<title>] (read only)
#   remote.sh close <handle> <pid>  Close() on ONE window, only if REGRESS_OPENED (driver.py's opened.json) says this run opened it. Says:
#                                   closed | gone (it was not there) | running "<program>" (window gone, program not) |
#                                   save "<title>" (it asks to save: nothing is pressed, nothing is saved) | open "<title>". A Notepad window gets
#                                   no Close(): that may close one of the owner's tabs. It is "open", and the driver ends the program: Windows
#                                   brings those tabs back on the next start
#   remote.sh uia read <pid> <handle> [<scratch>\<name>.png]
#                                   window "<title>", text "<value>" of an Edit or Document, Calculator's "Display is N", pane "<name>", Notepad's
#                                   selected tab as "tab <id>", Excel's "cell A1=12" to A4 ("cell A4=102 =SUM(A1:A3)") or "cells not read: <why>",
#                                   Google Earth's 3D view as "view drawn|flat colours=<n> top=<n>% sha256:<16 hex>" (flat: one colour fills 99%
#                                   of it), then picture sha256:<16 hex>. With a path the picture is also kept there
#   remote.sh uia blank <pid> <handle>          clears Calculator (Clear buttons), then "blank ok". Notepad is refused: no tab is ever emptied
#   remote.sh uia newtab <pid> <handle>         a new Notepad tab for this run: "tab <id>", only when it is new, selected and empty
#                                               (the rule of docs/spikes/r75-uia-spike.md section 5: told by its runtime id)
#   remote.sh uia endtab <pid> <handle> <tab>   close that one tab (File > Close tab, then Don't save, as docs/v1.4.0/cu2/s2-close.ps1)
#   remote.sh uia filebox <pid> <handle>        filename "<text>" for each File name box of a Save As window of that program (read only)
# Env: REGRESS_SSH_HOST (default ryzen; effibit01 is refused), REGRESS_SSH_USER (optional), REGRESS_OPENED (for close).
set -u
HOST=${REGRESS_SSH_HOST:-ryzen}
case "$HOST" in *effibit*) echo "STOP: remote.sh never connects to $HOST (Ryzen only)"; exit 2 ;; esac
TARGET=$HOST; [ -n "${REGRESS_SSH_USER:-}" ] && TARGET="$REGRESS_SSH_USER@$HOST"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 "$TARGET")

ps_run() {  # stdin: PowerShell text, sent as -EncodedCommand. What ssh itself says (its warnings) stays on stderr: it is no part of the answer
  local enc
  enc=$(iconv -f utf-8 -t utf-16le | base64 -w0)
  "${SSH[@]}" "powershell -NoProfile -NonInteractive -EncodedCommand $enc" 2> >(grep -v 'CLIXML\|<Objs\|^\*\* ' >&2) </dev/null | tr -d '\r' | grep .
}

scratch_ok() {
  case "$1" in *\\regress-desktop-*) ;; *) echo "STOP: $1 is not a regress-desktop-* scratch folder"; exit 2 ;; esac
  case "$1" in *..*|*\'*) echo "STOP: bad scratch path $1"; exit 2 ;; esac
}

is_number() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; }

in_session() {  # $1 = what it is, for the STOP line; stdin: PowerShell that ends with __ok or "__fail <why>". Runs it in the owner's session.
  local what=$1 id tmp out
  id="regress-desktop-ui-$(date +%s)-$$"
  tmp=$(mktemp); cat >"$tmp"
  scp -q -o BatchMode=yes "$tmp" "$TARGET:C:/Users/Public/$id.ps1" || { rm -f "$tmp"; echo "STOP: could not copy the script to $HOST"; return 1; }
  rm -f "$tmp"
  out=$(ps_run <<PS
\$id = '$id'; \$ps1 = "C:\Users\Public\\\$id.ps1"; \$txt = "C:\Users\Public\\\$id.txt"
\$u = if (\$env:TRELLIS_UIA_USER) { \$env:TRELLIS_UIA_USER } else { \$env:USERNAME }
\$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c powershell -NoProfile -ExecutionPolicy Bypass -File \$ps1 > \$txt 2>&1"
\$p = New-ScheduledTaskPrincipal -UserId \$u -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName \$id -Action \$a -Principal \$p | Out-Null
Start-ScheduledTask -TaskName \$id
for (\$i = 0; \$i -lt 60; \$i++) { Start-Sleep -Seconds 1; if ((Test-Path \$txt) -and (Get-ScheduledTask -TaskName \$id).State -eq 'Ready') { break } }  # the task starts about 1.5 s after the call: wait for its file
if (Test-Path \$txt) { Get-Content -LiteralPath \$txt }
Unregister-ScheduledTask -TaskName \$id -Confirm:\$false -ErrorAction SilentlyContinue
Remove-Item -LiteralPath \$ps1, \$txt -Force -ErrorAction SilentlyContinue
PS
)
  if printf '%s\n' "$out" | grep -qx '__ok'; then echo ok; printf '%s\n' "$out" | grep -vx '__ok' || true
  else echo "STOP: $what did not work: $(printf '%s' "$out" | grep '^__fail' | head -1 | sed 's/^__fail //')"; return 1; fi
}

# the five apps' windows; Calculator is shown by a Windows program that shows every Store app, so its title tells it
WINDOWS_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $AE = [System.Windows.Automation.AutomationElement]
  foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    try {
      $c = $w.Current; $name = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName
      if ($name -in 'Notepad', 'EXCEL', 'googleearth', 'mspaint' -or ($name -eq 'ApplicationFrameHost' -and $c.Name -eq 'Calculator')) {
        'W handle=' + $c.NativeWindowHandle + ' pid=' + $c.ProcessId + ' proc=' + $name + ' class=' + $c.ClassName + ' title=[' + ($c.Name -replace '[\r\n]+', ' ') + ']'
      }
    } catch { }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
PS
)

# one window, by handle AND program id. Never Notepad's: its Close() may close one tab only, and that may be a tab of the owner's
CLOSE_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $AE = [System.Windows.Automation.AutomationElement]
  $kids = [System.Windows.Automation.TreeScope]::Children
  $byPid = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, [int]__PID__)
  $byHandle = New-Object System.Windows.Automation.PropertyCondition($AE::NativeWindowHandleProperty, [int]__HANDLE__)
  $one = New-Object System.Windows.Automation.AndCondition($byPid, $byHandle)
  $no = foreach ($q in [char]0x27, [char]0x2019) {
    New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, "Don${q}t save", [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  }
  $dontSave = New-Object System.Windows.Automation.OrCondition($no[0], $no[1])
  function Asks($w) { try { [bool]$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $dontSave) } catch { $false } }
  $w = $AE::RootElement.FindFirst($kids, $one)
  if (-not $w) { 'gone' } else {
    $title = $w.Current.Name; $prog = (Get-Process -Id __PID__).ProcessName; $asks = $false; $why = ''
    if ($prog -eq 'Notepad') { $why = ' tabs this run did not make may be in it' }
    else {
      try { $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close() } catch { $why = ' ' + $_.Exception.Message }
      for ($i = 0; $i -lt 8 -and $w -and -not $asks; $i++) { Start-Sleep -Milliseconds 500; $w = $AE::RootElement.FindFirst($kids, $one); if ($w) { $asks = Asks $w } }
    }
    if ($asks) { 'save "' + $title + '"' }
    elseif ($w) { 'open "' + $title + '"' + $why }
    else {
      # a program of one copy (Excel, Google Earth) must be gone before it is opened again, or the next open makes no new window
      $still = $prog -ne 'ApplicationFrameHost' -and -not $AE::RootElement.FindFirst($kids, $byPid)
      for ($i = 0; $i -lt 20 -and $still; $i++) { $still = [bool](Get-Process -Id __PID__ -ErrorAction SilentlyContinue); if ($still) { Start-Sleep -Milliseconds 500 } }
      if ($still) { 'running "' + $prog + '"' } else { 'closed' }
    }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
PS
)

# the window's own text; Calculator cleared; the run's own Notepad tab; the File name box of a Save As window
UIA_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
  $AE = [System.Windows.Automation.AutomationElement]
  $byPid = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, [int]__PID__)
  $byHandle = New-Object System.Windows.Automation.PropertyCondition($AE::NativeWindowHandleProperty, [int]__HANDLE__)
  $win = $AE::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, (New-Object System.Windows.Automation.AndCondition($byPid, $byHandle)))
  if (-not $win) { throw 'that window is not on the owner desktop' }
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $items = @($all | Select-Object -First 400)
  function TextOf($e) {
    $p = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$p)) { return $p.DocumentRange.GetText(-1) }
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { return $p.Current.Value }
    return $null
  }
  $prog = (Get-Process -Id __PID__).ProcessName
  $down = [System.Windows.Automation.TreeScope]::Descendants
  function IdOf($e) { $e.GetRuntimeId() -join '.' }
  function Tabs { @($win.FindAll($down, [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem))) }
  function InFront($e) { $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected }
  function Named([string]$name) {  # in any window of this program: a menu or a question may sit outside the main one
    $is = [System.Windows.Automation.PropertyCondition]::new($AE::NameProperty, $name, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
    foreach ($top in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $byPid)) { $e = $top.FindFirst($down, $is); if ($e) { return $e } }
  }
  function DontSave { foreach ($q in [char]0x27, [char]0x2019) { $e = Named "Don${q}t save"; if ($e) { return $e } } }
  function Press($e) { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  if ('__MODE__' -in 'newtab', 'endtab' -and $prog -ne 'Notepad') { throw "only Notepad has tabs here, not $prog" }
  if ('__MODE__' -eq 'newtab') {
    $before = @(Tabs | ForEach-Object { IdOf $_ })
    $add = $win.FindFirst($down, [System.Windows.Automation.PropertyCondition]::new($AE::AutomationIdProperty, 'AddButton'))
    if (-not $add) { throw 'this Notepad has no Add New Tab button' }
    Press $add
    for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 250; $new = @(Tabs | Where-Object { (IdOf $_) -notin $before }); if ($new) { break } }
    if ($new.Count -ne 1) { throw "Add New Tab made $($new.Count) new tabs, not one" }
    Start-Sleep -Milliseconds 500
    if (-not (InFront $new[0])) { throw 'the new tab is not the one in front' }
    $doc = $win.FindFirst($down, [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document))
    $held = if ($doc) { TextOf $doc }
    if ($null -eq $held) { throw 'the text of the new tab cannot be read' }
    if ($held.Trim()) { throw 'the new tab is not empty' }
    'tab ' + (IdOf $new[0])
  } elseif ('__MODE__' -eq 'endtab') {
    function Mine { try { Tabs | Where-Object { (IdOf $_) -eq '__TAB__' } } catch { } }  # nothing when the tab, or the whole window, is gone
    $tab = Mine
    if (-not $tab) { 'gone' } else {
      if (DontSave) { throw 'Notepad already asks to save something, maybe a tab of the owner; nothing is pressed' }
      if (-not (InFront $tab)) { $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep -Milliseconds 500 }
      $file = @($items | Where-Object { $_.Current.Name -eq 'File' -and $_.Current.ControlType.ProgrammaticName -eq 'ControlType.MenuItem' })[0]
      if (-not $file) { throw 'no File menu' }
      $file.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand(); Start-Sleep -Milliseconds 600
      $close = Named 'Close tab'
      if (-not $close) { throw 'the File menu has no Close tab' }
      if (-not (InFront $tab)) { throw "the run's tab is not the one in front, so no tab is closed" }
      Press $close
      for ($i = 0; $i -lt 16 -and (Mine); $i++) {
        Start-Sleep -Milliseconds 250
        $dont = DontSave
        if ($dont) { try { Press $dont } catch { } }
      }
      if (Mine) { throw "the run's tab did not close" }
      'closed'
    }
  } elseif ('__MODE__' -eq 'filebox') {
    # plain Windows calls: UI Automation shows this box as a Pane without a value (docs/v1.4.0/cu36-fulltest-144-diagnose.md E2). WM_GETTEXT gives what
    # is in the box now. 1001 = the File name box of a Save As window; its address bar has the same number, but is no Edit
    Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class RdBox {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, StringBuilder s, uint f, uint ms, out IntPtr r);
  static string Cls(IntPtr h) { StringBuilder s = new StringBuilder(64); GetClassName(h, s, 64); return s.ToString(); }
  public static string[] Names(uint pid) {
    List<string> got = new List<string>();
    EnumWindows(delegate(IntPtr top, IntPtr a) {
      uint p; GetWindowThreadProcessId(top, out p);
      if (p == pid && IsWindowVisible(top) && Cls(top) == "#32770") EnumChildWindows(top, delegate(IntPtr h, IntPtr b) {
        if (GetDlgCtrlID(h) == 1001 && Cls(h) == "Edit" && IsWindowVisible(h)) {
          StringBuilder s = new StringBuilder(1024); IntPtr r;
          got.Add(SendMessageTimeout(h, 0x000D, (IntPtr)1024, s, 2, 3000, out r) == IntPtr.Zero ? "" : s.ToString());
        }
        return true; }, IntPtr.Zero);
      return true; }, IntPtr.Zero);
    return got.ToArray();
  }
}
'@
    $names = [RdBox]::Names(__PID__)
    if (-not $names) { throw 'no Save As window with a File name box is open' }
    $names | ForEach-Object { 'filename "' + $_ + '"' }
  } elseif ('__MODE__' -eq 'blank') {
    if ($prog -eq 'Notepad') { throw 'a Notepad tab is never emptied: it may be one of the owner''s' }
    foreach ($e in $items) {
      $id = $e.Current.AutomationId
      if ($id -eq 'clearButton' -or $id -eq 'ClearMemoryButton') {
        $iv = $null
        if ($e.Current.IsEnabled -and $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$iv)) { $iv.Invoke() }
      }
    }
    'blank ok'
  } else {
    'window "' + $win.Current.Name + '"'
    foreach ($e in $items) {
      $t = $e.Current.ControlType.ProgrammaticName
      if ($t -eq 'ControlType.Document' -or $t -eq 'ControlType.Edit') {
        $v = TextOf $e
        if ($v) { 'text "' + (($v -replace "`r?`n", ' | ').Trim()) + '"' }
      } elseif ($e.Current.AutomationId -eq 'CalculatorResults') {
        $e.Current.Name
      } elseif ($t -eq 'ControlType.Pane' -and $e.Current.Name) {
        'pane "' + $e.Current.Name + '"'
      }
    }
    if ($prog -eq 'Notepad') { foreach ($e in Tabs) { if (InFront $e) { 'tab ' + (IdOf $e) } } }
    if ($prog -eq 'EXCEL') {
      # Excel's own object model through its grid window, read only and with a time limit: a call may not return (docs/v1.4.0/cu2/s2-common.ps1 Xl-Read)
      Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class RdXl {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid iid, [MarshalAs(UnmanagedType.IDispatch)] out object o);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string cls, string title);
  public static object Window(IntPtr grid) { Guid g = new Guid("00020400-0000-0000-C000-000000000046"); object o; return AccessibleObjectFromWindow(grid, 0xFFFFFFF0, ref g, out o) == 0 ? o : null; }
}
'@
      $grid = [RdXl]::FindWindowEx([RdXl]::FindWindowEx([IntPtr]__HANDLE__, [IntPtr]::Zero, 'XLDESK', [NullString]::Value), [IntPtr]::Zero, 'EXCEL7', [NullString]::Value)
      if ($grid -eq [IntPtr]::Zero) { 'cells not read: no workbook is open' } else {
        $ps = [powershell]::Create()
        [void]$ps.AddScript({ param($g)
          try {
            $x = [RdXl]::Window([IntPtr]$g)
            if (-not $x -or $null -eq $x.RangeSelection) { return 'cells not read: Excel gives nothing (a cell may still be being edited)' }
            foreach ($a in 'A1', 'A2', 'A3', 'A4') { $c = $x.ActiveSheet.Range($a); $f = [string]$c.Formula; "cell $a=" + $c.Text + $(if ($f.StartsWith('=')) { ' ' + $f }) }
          } catch { 'cells not read: ' + ($_.Exception.Message -replace '[\r\n]+', ' ') }
        }).AddArgument([int64]$grid)
        $run = $ps.BeginInvoke()
        if ($run.AsyncWaitHandle.WaitOne(8000)) { $ps.EndInvoke($run) } else { 'cells not read: Excel did not answer in 8 s' }
      }
    }
    try {
      Add-Type -TypeDefinition 'using System; using System.Collections.Generic; using System.Runtime.InteropServices; public class RdPw { [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RdRect r); public struct RdRect { public int L, T, R, B; }
        public static string View(int[] p) {
          Dictionary<int, int> n = new Dictionary<int, int>(); int top = 0;
          for (int i = 0; i < p.Length; i++) { int k, c = p[i] &= 0xFFFFFF; n.TryGetValue(c, out k); n[c] = ++k; if (k > top) top = k; }
          byte[] b = new byte[p.Length * 4]; Buffer.BlockCopy(p, 0, b, 0, b.Length);
          string sha = BitConverter.ToString(System.Security.Cryptography.SHA256.Create().ComputeHash(b)).Replace("-", "").ToLowerInvariant().Substring(0, 16);
          return "view " + (top * 100L >= p.Length * 99L ? "flat" : "drawn") + " colours=" + n.Count + " top=" + (top * 100L / p.Length) + "% sha256:" + sha; } }'
      $h = [IntPtr]$win.Current.NativeWindowHandle
      $r = New-Object RdPw+RdRect
      [void][RdPw]::GetWindowRect($h, [ref]$r)
      $bmp = New-Object System.Drawing.Bitmap(($r.R - $r.L), ($r.B - $r.T))
      $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc()
      [void][RdPw]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
      $view = @($items | Where-Object { $_.Current.Name -eq 'RenderWidgetWindow' })[0]
      if ($view) {
        $v = New-Object RdPw+RdRect
        [void][RdPw]::GetWindowRect([IntPtr]$view.Current.NativeWindowHandle, [ref]$v)
        $part = [System.Drawing.Rectangle]::Intersect([System.Drawing.Rectangle]::FromLTRB($v.L - $r.L, $v.T - $r.T, $v.R - $r.L, $v.B - $r.T), [System.Drawing.Rectangle]::new(0, 0, $bmp.Width, $bmp.Height))
        if ($part.Width -gt 0 -and $part.Height -gt 0) {
          $px = New-Object int[] ($part.Width * $part.Height)
          $bits = $bmp.LockBits($part, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
          for ($y = 0; $y -lt $part.Height; $y++) { [System.Runtime.InteropServices.Marshal]::Copy([IntPtr]($bits.Scan0.ToInt64() + $y * $bits.Stride), $px, $y * $part.Width, $part.Width) }
          $bmp.UnlockBits($bits)
          [RdPw]::View($px)
        }
      }
      if ('__PNG__') { $bmp.Save('__PNG__', [System.Drawing.Imaging.ImageFormat]::Png) }
      $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
      $hash = [System.Security.Cryptography.SHA256]::Create().ComputeHash($ms.ToArray())
      'picture sha256:' + (($hash | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 16)
    } catch { }
  }
  '__ok'
} catch { '__fail ' + $_.Exception.Message }
PS
)

case "${1:-}" in
  apps)
    ps_run <<'PS'
# notepad, calculator, paint: built-ins. This is open-app's own rule (uia-helper.ps1 LaunchApp, cu23): the file in System32 or the Windows folder,
# else its alias in WindowsApps, else (Paint only) the Store package. Found anywhere else = installed, but open-app cannot start it.
# earth, excel: found through the Start menu.
$builtin = [ordered]@{ notepad = 'notepad.exe'; calculator = 'calc.exe'; paint = 'mspaint.exe' }
$store = @{ paint = 'Microsoft.Paint_8wekyb3d8bbwe' }
foreach ($k in $builtin.Keys) {
  $exe = $builtin[$k]
  $can = (Test-Path -LiteralPath (Join-Path (Join-Path $env:SystemRoot 'System32') $exe)) -or (Test-Path -LiteralPath (Join-Path $env:SystemRoot $exe))
  if (-not $can -and $env:LOCALAPPDATA) { $can = Test-Path -LiteralPath (Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'Microsoft') 'WindowsApps') $exe) -PathType Leaf }
  $packages = if (-not $can) { @(Get-AppxPackage -Name "*$k*" -ErrorAction SilentlyContinue) }
  if (-not $can -and $store[$k]) { $can = $store[$k] -in $packages.PackageFamilyName }
  if ($can) { "$k yes" }
  elseif ((Get-Command $exe -ErrorAction SilentlyContinue) -or $packages) { "$k NOT FOUND BY OPEN-APP: $exe" }
  else { "$k NOT INSTALLED" }
}
$apps = [ordered]@{ earth = 'googleearth.exe'; excel = 'EXCEL.EXE' }
$files = @{
  earth = @('C:\Program Files\Google\Google Earth Pro\client\googleearth.exe')
  excel = @('C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE', 'C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE')
}
foreach ($k in $apps.Keys) {
  $found = [bool](Get-Command $apps[$k] -ErrorAction SilentlyContinue)
  foreach ($f in $files[$k]) { if (Test-Path -LiteralPath $f) { $found = $true } }
  if (-not $found) { $found = Test-Path -LiteralPath ("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + $apps[$k]) }
  if ($found) { "$k yes" } else { "$k NOT INSTALLED" }
}
PS
    ;;
  forceclose)
    shift; [ $# -gt 0 ] || set -- notepad calculator excel earth paint
    NAMES=""
    for A in "$@"; do
      case "$A" in
        notepad) N="'notepad'" ;; calculator) N="'CalculatorApp','Calculator'" ;; excel) N="'EXCEL'" ;;
        earth) N="'googleearth'" ;; paint) N="'mspaint','PaintApp'" ;;
        *) echo "STOP: forceclose knows notepad, calculator, excel, earth and paint, not '$A'"; exit 2 ;;
      esac
      NAMES="${NAMES:+$NAMES,}$N"
    done
    OUT=$(ps_run <<PS
\$n = @($NAMES)
\$b = @(Get-Process -Name \$n -ErrorAction SilentlyContinue)
if (\$b) { 'was open: ' + ((\$b | ForEach-Object { \$_.Name + '(' + \$_.Id + ')' }) -join ', ') } else { 'was open: none' }
Stop-Process -Name \$n -Force -ErrorAction SilentlyContinue
for (\$i = 0; \$i -lt 20; \$i++) { Start-Sleep -Milliseconds 500; \$a = @(Get-Process -Name \$n -ErrorAction SilentlyContinue); if (-not \$a) { break } }
if (\$a) { 'STILL OPEN: ' + ((\$a | ForEach-Object { \$_.Name }) -join ', ') } else { 'now open: none' }
PS
)
    printf '%s\n' "$OUT" | grep -E '^(was open|now open|STILL OPEN):' || echo "STOP: the force-close on $HOST gave no answer"
    printf '%s\n' "$OUT" | grep -qx 'now open: none' || exit 1
    ;;
  windows) printf '%s\n' "$WINDOWS_PS" | in_session "the window list"; exit $? ;;
  close)
    WH=${2:-} PID=${3:-}
    is_number "$WH" && is_number "$PID" || { echo "STOP: close needs the window handle and the program id as numbers, not '$WH' '$PID'"; exit 2; }
    python3 -I -c 'import json, sys
sys.exit(0 if any((w["handle"], w["pid"]) == (int(sys.argv[2]), int(sys.argv[3])) for w in json.load(open(sys.argv[1], encoding="utf-8"))) else 1)' \
      "${REGRESS_OPENED:-}" "$WH" "$PID" 2>/dev/null || { echo "STOP: window $WH of program $PID is one this run did not open (REGRESS_OPENED), so it is not closed"; exit 2; }
    printf '%s\n' "$CLOSE_PS" | sed -e "s/__PID__/$PID/g" -e "s/__HANDLE__/$WH/g" | in_session "closing window $WH"; exit $?
    ;;
  uia)
    MODE=${2:-} PID=${3:-} WH=${4:-} TAB="" PNG=""
    case "$MODE" in read|blank|newtab|endtab|filebox) ;; *) echo "STOP: uia mode must be read, blank, newtab, endtab or filebox, not '$MODE'"; exit 2 ;; esac
    is_number "$PID" || { echo "STOP: uia needs a number as the program id, not '$PID'"; exit 2; }
    is_number "$WH" || { echo "STOP: uia needs a number as the window handle, not '$WH'"; exit 2; }
    if [ "$MODE" = endtab ]; then
      TAB=${5:-}
      case "$TAB" in ''|*[!0-9.-]*) echo "STOP: uia endtab needs the tab id that newtab gave, not '$TAB'"; exit 2 ;; esac
    elif [ "$MODE" = read ] && [ -n "${5:-}" ]; then
      PNG=$5; scratch_ok "$PNG"
      case "$PNG" in *.png) ;; *) echo "STOP: the kept picture must be a .png, not '$PNG'"; exit 2 ;; esac
    fi
    printf '%s\n' "${UIA_PS//__PNG__/"$PNG"}" | sed -e "s/__PID__/$PID/g" -e "s/__HANDLE__/$WH/g" -e "s/__MODE__/$MODE/g" -e "s/__TAB__/$TAB/g" | in_session "uia $MODE on program $PID"; exit $?
    ;;
  mkscratch) scratch_ok "$2"; ps_run <<<"New-Item -ItemType Directory -Force -Path '$2' | Out-Null; 'made'" ;;
  put) scratch_ok "$3"; scp -q -o BatchMode=yes "$2" "$TARGET:$(printf '%s' "$3" | tr '\\' '/')/" && echo put ;;
  get) scratch_ok "$2"; scp -q -o BatchMode=yes "$TARGET:$(printf '%s' "$2" | tr '\\' '/')" "$3" && echo got ;;
  exists) case "$2" in *\'*) echo "STOP: bad path"; exit 2 ;; esac
    ps_run <<<"if (Test-Path -LiteralPath '$2') { 'yes' } else { 'no' }" ;;
  rmscratch) scratch_ok "$2"; ps_run <<<"Remove-Item -LiteralPath '$2' -Recurse -Force -ErrorAction SilentlyContinue; 'removed'" ;;
  *) echo "usage: remote.sh apps|forceclose|mkscratch|put|get|exists|rmscratch|windows|close|uia ..." >&2; exit 2 ;;
esac
