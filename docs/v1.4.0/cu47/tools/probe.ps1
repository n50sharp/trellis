# v1.4.0 cu47 probe (Ryzen only), run in the owner's session by run.sh. Speaks the helper's own line protocol. Touches only what it makes: one
# new Notepad tab or one small form. Stops when the owner used mouse or keyboard in the last 5 minutes, and at the first refusal.
$dir = 'C:\Users\Public\cu47-proof'; $ErrorActionPreference = 'Stop'
$job = [System.IO.File]::ReadAllLines("$dir\job.txt")   # not Get-Content: its strings carry properties that hang ConvertTo-Json
$began = [System.Diagnostics.Stopwatch]::StartNew()
$part = $job[0]; $variants = $job[1] -split ' '; $times = [int]$job[2]; $text = $job[3]
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public class I47 {
  [StructLayout(LayoutKind.Sequential)] struct L { public uint c; public uint t; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref L l);
  [DllImport("user32.dll")] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  public static string NameBox(IntPtr dlg) {   // the File name box of a Save As window: class Edit, id 1001
    IntPtr hit = IntPtr.Zero; EnumChildWindows(dlg, delegate(IntPtr h, IntPtr l) { StringBuilder c = new StringBuilder(64); GetClassName(h, c, 64); if (c.ToString() == "Edit" && GetDlgCtrlID(h) == 1001) { hit = h; return false; } return true; }, IntPtr.Zero);
    if (hit == IntPtr.Zero) return "no File name box"; StringBuilder b = new StringBuilder(4096); SendMessage(hit, 0xD, (IntPtr)4096, b); return b.ToString();
  }
  // while the helper types: "mouse" = one small mouse move from another program, as the owner's hand gives; "front" = the window is minimised
  public static void Later(int ms, string what, IntPtr h) {
    new System.Threading.Thread(delegate() { System.Threading.Thread.Sleep(ms); 
      if (what == "mouse") mouse_event(1, 1, 0, 0, IntPtr.Zero);
      else if (what == "hand") for (int i = 0; i < 12; i++) { mouse_event(1, i % 2 == 0 ? 2 : -2, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(8); }
      else if (what == "key") { keybd_event(0x87, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(70); keybd_event(0x87, 0, 2, IntPtr.Zero); }   // F24, which does nothing
      else ShowWindowAsync(h, 6); }).Start();
  }
  public static void Empty(IntPtr top) { SendMessage(FindWindowEx(top, IntPtr.Zero, null, null), 0xC, IntPtr.Zero, new StringBuilder()); }
  public static uint Ms() { L l = new L(); l.c = 8; GetLastInputInfo(ref l); return unchecked((uint)Environment.TickCount - l.t); }
  public static string Box(IntPtr top) { IntPtr k = FindWindowEx(top, IntPtr.Zero, null, null); StringBuilder b = new StringBuilder(4096); SendMessage(k, 0xD, (IntPtr)4096, b); return b.ToString(); }
}
'@
$idle = [int]([I47]::Ms() / 1000)
$own = if (Test-Path "$dir\ended.txt") { ([Environment]::TickCount - [int](Get-Content "$dir\ended.txt")) / 1000 } else { 1e9 }   # our own last input is not the owner's
if ($idle -lt 300 -and $idle -lt $own - 2) { "IN USE: the owner touched the machine $idle s ago; nothing was done"; exit }
"$(Get-Date -Format o) $part, [$text] x $times each, variants: $($variants -join ' '); owner idle $idle s; helper sha256 $((Get-FileHash "$dir\uia-helper.ps1").Hash.Substring(0, 16).ToLower())"
$srv = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0); $srv.Start()
$helper = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$dir\uia-helper.ps1`" -Port $($srv.LocalEndpoint.Port) -Token t"
$cli = $srv.AcceptTcpClient(); $cli.ReceiveTimeout = 10000; $rd = [System.IO.StreamReader]::new($cli.GetStream()); $wr = [System.IO.StreamWriter]::new($cli.GetStream()); $wr.AutoFlush = $true
[void]$rd.ReadLine(); $script:id = 0; $F = @{ route = 'foreground'; system = $true }
function Ask([string]$m, $p = @{}) {
  $script:id++; $wr.WriteLine((ConvertTo-Json -Compress -Depth 8 ([ordered]@{ id = $script:id; m = $m; p = $p })))
  $a = ConvertFrom-Json $rd.ReadLine(); if (-not $a.ok) { throw "$m refused: $($a.e.code) $($a.e.message)" }; $a.r
}
function Inp([string]$verb, $more) { $p = @{ handle = $h; verb = $verb } + $F; foreach ($k in $more.Keys) { $p[$k] = $more[$k] }; [void](Ask 'input' $p) }
function Key([int[]]$mods, [int]$vk) { Inp 'key' @{ key = @{ mods = $mods; vk = $vk } } }
function Tree { (Ask 'snapshot' @{ handle = $h; maxNodes = 500 }).nodes }
function Got { if ($part -eq 'console') { if (Test-Path "$dir\line.txt") { [System.IO.File]::ReadAllText("$dir\line.txt") } else { '' } } elseif ($part -eq 'dialog' -and $dlg) { [I47]::NameBox($dlg) } elseif ($part -in 'box', 'stops', 'touch') { [I47]::Box([IntPtr][int64]$h) } else { ([string](Ask 'read' @{ handle = $h; runtimeId = $doc.runtimeId; what = 'Text' })).TrimEnd("`r", "`n") } }
$form = $null; $w = $null; $tab = @(); $dlg = $null
try {
  if ($part -eq 'box') {
    $form = Start-Process powershell.exe -PassThru -NoNewWindow -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -File `"$dir\form.ps1`""
    for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 200; $w = @((Ask 'windows') | Where-Object { $_.pid -eq $form.Id -and $_.title -eq 'cu47 form' })[0]; if ($w) { break } }
    $h = [string]$w.handle; Inp 'click' @{ at = @{ x = 100; y = 82 }; button = 'left'; count = 1 }
  } elseif ($part -eq 'stops') {   # the stops still work: the owner's hand, another window in front, a password box
    foreach ($what in 'nothing', 'mouse', 'front', 'password') {
      $form = Start-Process powershell.exe -PassThru -NoNewWindow -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -File `"$dir\form.ps1`" $what"; $w = $null
      for ($i = 0; $i -lt 60 -and -not $w; $i++) { Start-Sleep -Milliseconds 200; $w = @((Ask 'windows') | Where-Object { $_.pid -eq $form.Id -and $_.title -eq 'cu47 form' })[0] }
      $h = [string]$w.handle; Inp 'click' @{ at = @{ x = 100; y = 82 }; button = 'left'; count = 1 }
      if ($what -in 'mouse', 'front') { [I47]::Later(1000, $what, [IntPtr][int64]$h) }
      $said = try { Inp 'type' @{ text = $text }; 'sent' } catch { $_.Exception.Message }; Start-Sleep -Milliseconds 300
      "  ${what}: $said | the box holds $((Got).Length) of $($text.Length) characters$(if ($what -ne 'password') { ", the start of the text: $($text.StartsWith((Got)))" })"
      Stop-Process -Id $form.Id -Force; $form = $null; Start-Sleep -Milliseconds 1200
    }
    $variants = @()
  } elseif ($part -eq 'touch') {   # how often is the owner's hand noticed: a single event, a hand on the mouse, a key press
    $form = Start-Process powershell.exe -PassThru -NoNewWindow -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -File `"$dir\form.ps1`" plain"
    for ($i = 0; $i -lt 60 -and -not $w; $i++) { Start-Sleep -Milliseconds 200; $w = @((Ask 'windows') | Where-Object { $_.pid -eq $form.Id -and $_.title -eq 'cu47 form' })[0] }
    $h = [string]$w.handle; Inp 'click' @{ at = @{ x = 100; y = 82 }; button = 'left'; count = 1 }
    foreach ($what in 'mouse', 'hand', 'key') { $stops = 0; $sent = @()
      for ($i = 0; $i -lt $times; $i++) {
        Key @(0x11) 0x41; [I47]::Later(700 + 3 * $i, $what, [IntPtr]::Zero)
        try { Inp 'type' @{ text = $text } } catch { if ($_.Exception.Message -like '*user_active*') { $stops++ } else { throw } }
        $sent += (Got).Length; Start-Sleep -Milliseconds 1300   # the helper wants 1 s of quiet after a touch
      }
      "  ${what}: stopped $stops of $times; characters in the box: $($sent -join ' ') of $($text.Length)"
    }
    $variants = @()
  } elseif ($part -eq 'console') {   # one other app: a classic console window of our own that writes down each line it gets
    [System.IO.File]::WriteAllText("$dir\reader.ps1", '$Host.UI.RawUI.WindowTitle = "cu47 console"; for (;;) { $l = Read-Host; [System.IO.File]::WriteAllText("' + $dir + '\line.txt", $l) }')
    $form = Start-Process conhost.exe -PassThru -ArgumentList "powershell.exe -NoProfile -ExecutionPolicy Bypass -File $dir\reader.ps1"
    for ($i = 0; $i -lt 60 -and -not $w; $i++) { Start-Sleep -Milliseconds 250; $w = @((Ask 'windows') | Where-Object { $_.title -eq 'cu47 console' })[0] }
    if (-not $w) { throw 'our console did not open' }; $h = [string]$w.handle; "  $($w.process) $($w.className)"; Start-Sleep -Milliseconds 500
  } elseif ($part -like 'file-*') {   # an empty file of our own; Notepad checks spelling in .txt, by default not in .log
    if (@(Get-Process Notepad -ErrorAction SilentlyContinue).Count) { throw 'the owner has Notepad open: not touched' }
    $name = "cu47-$PID.$($part.Substring(5))"; $file = "$dir\$name"; [System.IO.File]::WriteAllText($file, ''); Start-Process notepad.exe $file
    for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 250; $w = @((Ask 'windows') | Where-Object { $_.process -like 'Notepad*' -and $_.title -like "*cu47-$PID*" })[0]; if ($w) { break } }
    if (-not $w) { throw 'our file did not open' }; $h = [string]$w.handle; Start-Sleep -Seconds 1; $n = Tree
    $tab = @($n | Where-Object { $_.controlType -eq 'TabItem' -and $_.selected -and $_.name -like "cu47-$PID*" }); $doc = @($n | Where-Object controlType -eq 'Document')[0]
    $before = @($n | Where-Object { $_.controlType -eq 'TabItem' -and $_.runtimeId -ne $tab[0].runtimeId } | ForEach-Object runtimeId)
    if ($tab.Count -ne 1 -or (Got)) { $tab = @(); throw 'our empty file is not in front' }
    Inp 'click' @{ at = @{ runtimeId = $doc.runtimeId }; button = 'left'; count = 1 }
  } elseif ($part -eq 'look') {   # read only, counts and lengths, never the owner's text
    $fg = [string][I47]::GetForegroundWindow().ToInt64(); $all = @(Ask 'windows'); "  in front: $(@($all | Where-Object { [string]$_.handle -eq $fg }).process) $fg"
    foreach ($x in @($all | Where-Object process -like 'Notepad*')) {
      $h = [string]$x.handle; $n = Tree; $tabs = @($n | Where-Object controlType -eq 'TabItem'); $sel = @($tabs | Where-Object selected); $doc = @($n | Where-Object controlType -eq 'Document')[0]
      "  Notepad $h pid $($x.pid): $($tabs.Count) tabs, selected number $($tabs.IndexOf($sel[0]) + 1), unnamed new tab $($sel[0].name -like 'Untitled*'), $((Got).Length) characters"
    }
    $variants = @()
  } elseif ($part -eq 'tidy') {   # a stopped run's own tab: the last one and selected, only when it is empty or holds exactly the probe's text
    $hits = @(foreach ($x in @((Ask 'windows') | Where-Object process -like 'Notepad*')) {
      $h = [string]$x.handle; $n = Tree; $tabs = @($n | Where-Object controlType -eq 'TabItem'); $doc = @($n | Where-Object controlType -eq 'Document')[0]; $is = Got
      if ($tabs[-1].selected -and (($is -eq '' -and $tabs[-1].name -like 'Untitled*') -or $is -ceq $text)) { @{ w = $x; tab = $tabs[-1]; doc = $doc; before = @($tabs | ForEach-Object runtimeId) } }
    })
    if ($hits.Count -ne 1) { throw "$($hits.Count) windows with a probe tab in front: not touched" }
    $w = $hits[0].w; $h = [string]$w.handle; $doc = $hits[0].doc; $before = $hits[0].before; $mine = @($hits[0].tab)
    Inp 'click' @{ at = @{ runtimeId = $doc.runtimeId }; button = 'left'; count = 1 }
    $tab = $mine; $variants = @()
  } else {
    if (@(Get-Process Notepad -ErrorAction SilentlyContinue).Count) { throw 'the owner has Notepad open: not touched' }
    $w = Ask 'launch' @{ exe = 'notepad.exe'; title = 'Notepad' }; $h = [string]$w.handle; Start-Sleep -Seconds 1
    $n = Tree; $before = @($n | Where-Object controlType -eq 'TabItem' | ForEach-Object runtimeId)
    [void](Ask 'act' @{ handle = $h; runtimeId = @($n | Where-Object automationId -eq 'AddButton')[0].runtimeId; verb = 'invoke' }); Start-Sleep -Milliseconds 1200
    $n = Tree; $tab = @($n | Where-Object { $_.controlType -eq 'TabItem' -and $_.runtimeId -notin $before }); $doc = @($n | Where-Object controlType -eq 'Document')[0]
    if ($tab.Count -ne 1 -or -not $tab[0].selected -or (Got).Trim()) { throw 'no new empty tab in front' }
    Inp 'click' @{ at = @{ runtimeId = $doc.runtimeId }; button = 'left'; count = 1 }
    if ($part -eq 'dialog') {   # the File name box of Notepad's own Save As window; Esc at the end, nothing is saved
      Key @(0x11, 0x10) 0x53; for ($k = 0; $k -lt 60 -and [string][I47]::GetForegroundWindow().ToInt64() -eq $h; $k++) { Start-Sleep -Milliseconds 50 }
      if ($k -eq 60) { throw 'no Save As window came' }; Start-Sleep -Milliseconds 700; $dlg = [I47]::GetForegroundWindow(); "  File name box found: $([I47]::NameBox($dlg) -ne 'no File name box')"
    }
  }
  $bad = @{}; $late = @{}; $took = @{}; foreach ($v in $variants) { $bad[$v] = 0; $late[$v] = 0; $took[$v] = 0 }
  for ($i = 1; $i -le $times; $i++) { foreach ($v in $variants) {
    if ($began.Elapsed.TotalSeconds -gt 85) { throw "85 s are over at time $i of $times; no result counts" }
    $send, $after = $v -split '\+'; Set-Content "$dir\variant.txt" $send   # <how it is sent>+<what comes straight after it>
    if ($part -eq 'box') { [I47]::Empty([IntPtr][int64]$h) } elseif ($part -eq 'console') { Remove-Item "$dir\line.txt" -ErrorAction SilentlyContinue } else { Key @(0x11) 0x41 }
    $t = [System.Diagnostics.Stopwatch]::StartNew(); Inp 'type' @{ text = $text + $(if ($part -eq 'console') { "`n" }) }; $took[$v] += $t.ElapsedMilliseconds; $t.Restart()
    if ($after -eq 'end') { Key @() 0x23 }
    if ($after -eq 'read') { [void](Got) }
    if ($after -eq 'restsaveas') { Start-Sleep -Milliseconds 1200 }   # the text is in before the next key comes
    if ($after -like '*saveas') {   # what cu45's file proof did: Ctrl+Shift+S straight after the text; then Esc, nothing is saved
      Key @(0x11, 0x10) 0x53; $s1 = $t.ElapsedMilliseconds
      for ($k = 0; $k -lt 60 -and [string][I47]::GetForegroundWindow().ToInt64() -eq $h; $k++) { Start-Sleep -Milliseconds 50 }
      if ($k -eq 60) { throw 'no Save As window came' }; $s2 = $t.ElapsedMilliseconds; Start-Sleep -Milliseconds 300; Key @() 0x1B; $s3 = $t.ElapsedMilliseconds
      for ($k = 0; $k -lt 60 -and [string][I47]::GetForegroundWindow().ToInt64() -ne $h; $k++) { Start-Sleep -Milliseconds 50 }
      if ($k -eq 60) { throw 'the Save As window did not close' }
      if ($i -eq 2) { "    (ms after the text: key sent $s1, window up $s2, Esc sent $s3, closed $($t.ElapsedMilliseconds))" }
    }
    $seen = @(); foreach ($at in $(if ($after -like '*saveas') { 0, 3000 } elseif ($after) { 900, 2000 } else { 250, 1200 })) {
      $left = $at - $t.ElapsedMilliseconds; if ($left -gt 0) { Start-Sleep -Milliseconds $left }
      $seen += Got; if ($seen[-1] -ceq $text -or $seen[-1].Length -ge $text.Length) { break }   # all letters are there: right, or wrong for good (live/07: the same at 3 s)
    }
    if ($seen[-1] -cne $text) { $bad[$v]++; "    $v ${i}: " + (($seen | ForEach-Object { "[$_] $($_.Length)" }) -join '  ->  ') }
    elseif ($seen[0] -cne $text) { $late[$v]++; "    $v ${i}: LATE [$($seen[0])] -> right" }
  } }
  "  loop took $([int]$began.Elapsed.TotalSeconds) s"
  foreach ($v in $variants) { "  ${v}: WRONG $($bad[$v]) of $times, late but right $($late[$v]); request took $([int]($took[$v] / $times)) ms" }
} catch { "FAILED: $($_.Exception.Message) $($_.ScriptStackTrace)" }
finally {
  if ($dlg) { try { Key @() 0x1B; Start-Sleep -Milliseconds 500 } catch { "  Esc failed: $($_.Exception.Message)" }; $dlg = $null }
  try { if ($tab.Count -eq 1) {   # only this run's own tab, and only while it is the one in front
    if (@((Tree) | Where-Object { $_.runtimeId -eq $tab[0].runtimeId -and $_.selected }).Count) {
      Key @(0x11) 0x57; Start-Sleep -Milliseconds 900
      $no = @((Tree) | Where-Object { $_.controlType -eq 'Button' -and $_.name -match "^Don.t save$" })[0]
      if ($no) { [void](Ask 'act' @{ handle = $h; runtimeId = $no.runtimeId; verb = 'invoke' }); Start-Sleep -Milliseconds 700 }
    }
    $n = Tree; "  this run's tab is gone: $(-not @($n | Where-Object runtimeId -eq $tab[0].runtimeId)); tabs before $($before.Count), now $(@($n | Where-Object controlType -eq 'TabItem').Count)"
  } } catch { "  CLEANUP FAILED: $($_.Exception.Message)" }
  if ($file) { Remove-Item $file -ErrorAction SilentlyContinue }
  if ($tab.Count -eq 1) { Stop-Process -Id $w.pid -Force -ErrorAction SilentlyContinue }
  if ($form) { Stop-Process -Id $form.Id -Force -ErrorAction SilentlyContinue }
  try { $wr.WriteLine('{"id":0,"m":"quit","p":{}}') } catch { }; Start-Sleep -Milliseconds 300; Stop-Process -Id $helper.Id -Force -ErrorAction SilentlyContinue; $srv.Stop()
  [Environment]::TickCount | Set-Content "$dir\ended.txt"
}
'done'
