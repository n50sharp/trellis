# v1.4.0 cu45 live proof (Ryzen only), run in the owner's session by live.sh. Starts the CHANGED uia-helper.ps1 itself and speaks its own
# line protocol to it, as helper.ts does. Touches only what it makes: C:\Users\Public\cu45-proof, one Notepad tab, one Paint
# window, two small forms. Stops when the owner used mouse or keyboard in the last 5 minutes.
$part = '__PART__'; $dir = 'C:\Users\Public\cu45-proof'
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class I45 { [StructLayout(LayoutKind.Sequential)] struct L { public uint c; public uint t; } [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref L l); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); public static uint Ms() { L l = new L(); l.c = 8; GetLastInputInfo(ref l); return unchecked((uint)Environment.TickCount - l.t); } }'
$idle = [int]([I45]::Ms() / 1000)
# this proof's own clicks count as input too: a next part may start when nothing came after the end of the part before it
$own = if (Test-Path "$dir\ended.txt") { ([Environment]::TickCount - [int](Get-Content "$dir\ended.txt")) / 1000 } else { 1e9 }
if ($idle -lt 300 -and $idle -lt $own - 2) { "IN USE: the owner touched the machine $idle s ago; nothing was done"; exit }
"$(Get-Date -Format o) part $part, owner idle for $idle s, session $((Get-Process -Id $PID).SessionId)"
"helper sha256 $((Get-FileHash "$dir\uia-helper.ps1").Hash.Substring(0, 16).ToLower())"
$srv = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0); $srv.Start()
$helper = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$dir\uia-helper.ps1`" -Port $($srv.LocalEndpoint.Port) -Token t"
$cli = $srv.AcceptTcpClient(); $rd = [System.IO.StreamReader]::new($cli.GetStream()); $wr = [System.IO.StreamWriter]::new($cli.GetStream()); $wr.AutoFlush = $true
[void]$rd.ReadLine(); $script:id = 0
function Ask([string]$m, $p = @{}, [string]$say = '') {   # one request; prints the helper's own answer when $say is given
  $script:id++; $wr.WriteLine((ConvertTo-Json -Compress -Depth 8 ([ordered]@{ id = $script:id; m = $m; p = $p })))
  $line = $rd.ReadLine(); if ($say) { "  $say -> $($line -replace '^\{"id":\d+,', '{')" | Out-Host }
  ConvertFrom-Json $line
}
function Cover($at, [bool]$onTop) {   # a window of another program, in front; at a place
  $p = Start-Process powershell.exe -PassThru -NoNewWindow -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -File `"$dir\form.ps1`" cover plain $($at.x) $($at.y) $([int]$onTop)"
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 200; $w = @((Ask 'windows').r | Where-Object { $_.pid -eq $p.Id -and $_.title -eq 'cu45 cover' })[0]; if ($w) { break } }
  "    (a window of another program at $($at.x),$($at.y), $($w.handle))" | Out-Host
  [void](Inp ([string]$w.handle) 'click' (@{ at = @{ x = 60; y = 60 }; button = 'left'; count = 1 } + $F) ''); $p
}
function Inp([string]$h, [string]$verb, $more, [string]$say) { $p = @{ handle = $h; verb = $verb }; foreach ($k in $more.Keys) { $p[$k] = $more[$k] }; Ask 'input' $p $say }
$F = @{ route = 'foreground'; system = $true }
function Click([string]$h, $node, [string]$say, $route = $F) { Inp $h 'click' (@{ at = @{ runtimeId = $node.runtimeId }; button = 'left'; count = 1 } + $route) $say }
function TypeText([string]$h, [string]$text, [string]$say, $more = $F) { Inp $h 'type' (@{ text = $text } + $more) $say }
function Key([string]$h, [int[]]$mods, [int]$vk, [string]$say) { Inp $h 'key' (@{ key = @{ mods = $mods; vk = $vk } } + $F) $say }
function Held { for ($i = 0; $i -lt 20; $i++) { try { $x = Get-Content -Raw "$dir\state.txt"; if ($x) { return $x } } catch { }; Start-Sleep -Milliseconds 70 }; 'boxes not read' }   # the form is writing it
function Tree([string]$h) { (Ask 'snapshot' @{ handle = $h; maxNodes = 500 }).r.nodes }
function Dialog([string]$owner) {   # the app's dialog on the helper's window list
  for ($i = 0; $i -lt 30; $i++) { $w = @((Ask 'windows').r | Where-Object { $_.className -eq '#32770' -and $_.owner -eq $owner })[0]; if ($w) { return $w }; Start-Sleep -Milliseconds 300 }
  throw 'no dialog of that window is on the list'
}
# the File name box and the button (1 = Save or Open) of a file dialog, by the ids Windows gives them
function FileBox($nodes) { @($nodes | Where-Object { $_.className -eq 'Edit' -and $_.automationId -in '1001', '1148' })[0] }
function OkButton($nodes) { @($nodes | Where-Object { $_.className -eq 'Button' -and $_.automationId -eq '1' })[0] }
function FillDialog([string]$app, [string]$path) {
  $d = Dialog $app; "  dialog on the list: $(ConvertTo-Json -Compress $d)"
  $n = Tree $d.handle; $box = FileBox $n; $ok = OkButton $n
  "  File name box: $($box.controlType) class=$($box.className) id=$($box.automationId) patterns=[$($box.patterns -join ',')] password=$([bool]$box.password); button: $($ok.controlType) `"$($ok.name)`""
  if (-not $box -or -not $ok) { $n | ForEach-Object { "    $($_.depth) $($_.controlType) '$($_.className)' id=$($_.automationId)" }; throw 'box or button not found' }
  [void](TypeText $d.handle 'bg' 'type "bg" at the box, BACKGROUND' @{ at = @{ runtimeId = $box.runtimeId } })
  $same = FileBox (Tree $app); "  the same box in the app window's own tree: $($same.runtimeId -eq $box.runtimeId)"
  if ($part -eq 'notepad') {
    $c = Cover @{ x = $box.rect.x + [int]($box.rect.w / 2) - 200; y = $box.rect.y - 100 } $true   # over the middle of the box
    try { [void](Click $app $same 'another program''s always-on-top window lies over the box: click') } finally { Stop-Process -Id $c.Id -Force }
    $c = Cover @{ x = 0; y = 0 } $false
    try {
      "  another program is in front: $([string][I45]::GetForegroundWindow().ToInt64() -notin $app, $d.handle)"
      [void](Click $app $same 'click the box, foreground, asked on the app window')
      "  in front now: the dialog $([string][I45]::GetForegroundWindow().ToInt64() -eq $d.handle)"
    } finally { Stop-Process -Id $c.Id -Force }
  } else { [void](Click $app $same 'click the box, foreground, asked on the app window') }
  [void](Key $app @(0x11) 0x41 'ctrl+a')
  [void](TypeText $app $path "type the path, no ref, asked on the app window")
  [void](Click $d.handle $ok 'click the button, foreground, asked on the dialog itself')
  Start-Sleep -Milliseconds 1500
  "  dialog still on the list: $([bool]@((Ask 'windows').r | Where-Object { $_.handle -eq $d.handle }))"
}
try {
  if ($part -eq 'list') {   # read only: what the window list adds, without titles
    $t = [System.Diagnostics.Stopwatch]::StartNew(); $all = @((Ask 'windows').r); "  $($all.Count) windows in $($t.ElapsedMilliseconds) ms; owned by another one on the list:"
    $all | Where-Object owner | ForEach-Object { "    $($_.process) $($_.className) $($_.handle), owner $($_.owner)" }
  }
  if ($part -eq 'letters') {   # does Notepad hold exactly the letters that were typed? 20 times in one new tab of its own
    if (@(Get-Process Notepad -ErrorAction SilentlyContinue).Count) { throw 'the owner has Notepad open: not touched' }
    $w = (Ask 'launch' @{ exe = 'notepad.exe'; title = 'Notepad' }).r; $h = [string]$w.handle; Start-Sleep -Seconds 1
    $n = Tree $h; $before = @($n | Where-Object controlType -eq 'TabItem' | ForEach-Object runtimeId)
    [void](Ask 'act' @{ handle = $h; runtimeId = @($n | Where-Object automationId -eq 'AddButton')[0].runtimeId; verb = 'invoke' }); Start-Sleep -Milliseconds 1200
    $n = Tree $h; $tab = @($n | Where-Object { $_.controlType -eq 'TabItem' -and $_.runtimeId -notin $before }); $doc = @($n | Where-Object controlType -eq 'Document')[0]
    if ($tab.Count -ne 1 -or -not $tab[0].selected -or (Ask 'read' @{ handle = $h; runtimeId = $doc.runtimeId; what = 'Text' }).r.Trim()) { throw 'no new empty tab in front' }
    [void](Click $h $doc ''); $wrong = 0
    for ($i = 1; $i -le 20; $i++) {
      [void](Key $h @(0x11) 0x41 ''); [void](TypeText $h 'cu45 live proof' ''); Start-Sleep -Milliseconds 250
      $got = (Ask 'read' @{ handle = $h; runtimeId = $doc.runtimeId; what = 'Text' }).r.TrimEnd("`r", "`n")
      if ($got -cne 'cu45 live proof') { $wrong++; "    time ${i}: [$got]" }
    }
    "  typed 20 times on route foreground, wrong $wrong times"
    if (@((Tree $h) | Where-Object { $_.runtimeId -eq $tab[0].runtimeId -and $_.selected }).Count) {
      [void](Key $h @(0x11) 0x57 ''); Start-Sleep -Milliseconds 900
      $no = @((Tree $h) | Where-Object { $_.controlType -eq 'Button' -and $_.name -match "^Don.t save$" })[0]
      if ($no) { [void](Ask 'act' @{ handle = $h; runtimeId = $no.runtimeId; verb = 'invoke' }); Start-Sleep -Milliseconds 700 }
    }
    $n = Tree $h; "  this run's tab is gone: $(-not @($n | Where-Object runtimeId -eq $tab[0].runtimeId)); tabs before $($before.Count), now $(@($n | Where-Object controlType -eq 'TabItem').Count)"
    Stop-Process -Id $w.pid -Force -ErrorAction SilentlyContinue
  }
  if ($part -eq 'tabclean') {   # a tab a failed notepad part left behind: only one that holds exactly this proof's text
    if (@(Get-Process Notepad -ErrorAction SilentlyContinue).Count) { throw 'the owner has Notepad open: not touched' }
    $w = (Ask 'launch' @{ exe = 'notepad.exe'; title = 'Notepad' }).r; $h = [string]$w.handle; Start-Sleep -Seconds 1
    $n = Tree $h; $tabs = @($n | Where-Object controlType -eq 'TabItem'); $left = @($tabs | Where-Object name -like '*cu45 live proof*')
    "  $($tabs.Count) tabs, $($left.Count) of them named by this proof's text"
    foreach ($t in $left) {
      [void](Ask 'act' @{ handle = $h; runtimeId = $t.runtimeId; verb = 'select' }); Start-Sleep -Milliseconds 700
      $n = Tree $h; $doc = @($n | Where-Object controlType -eq 'Document')[0]
      if ((Ask 'read' @{ handle = $h; runtimeId = $doc.runtimeId; what = 'Text' }).r.Trim() -cne 'cu45 live proof' -or -not @($n | Where-Object { $_.runtimeId -eq $t.runtimeId -and $_.selected })) { '  another text: left alone'; continue }
      [void](Click $h $doc ''); [void](Key $h @(0x11) 0x57 'ctrl+w'); Start-Sleep -Milliseconds 900
      $no = @((Tree $h) | Where-Object { $_.controlType -eq 'Button' -and $_.name -match "^Don.t save$" })[0]
      if ($no) { [void](Ask 'act' @{ handle = $h; runtimeId = $no.runtimeId; verb = 'invoke' } "Don't save, this proof's own tab"); Start-Sleep -Milliseconds 700 }
    }
    "  left now: $(@((Tree $h) | Where-Object { $_.controlType -eq 'TabItem' -and $_.name -like '*cu45 live proof*' }).Count); tabs: $(@((Tree $h) | Where-Object controlType -eq 'TabItem').Count)"
    Stop-Process -Id $w.pid -Force -ErrorAction SilentlyContinue
  }
  if ($part -eq 'notepad') {
    Remove-Item "$dir\notepad-saved.txt" -ErrorAction SilentlyContinue
    $was = @(Get-Process Notepad -ErrorAction SilentlyContinue).Count; "  Notepad running before: $was"
    if ($was) { throw 'the owner has Notepad open: not touched' }
    $w = (Ask 'launch' @{ exe = 'notepad.exe'; title = 'Notepad' }).r; $h = [string]$w.handle; "  opened $($w.process) $h"
    $n = Tree $h; $before = @($n | Where-Object controlType -eq 'TabItem' | ForEach-Object runtimeId)
    [void](Ask 'act' @{ handle = $h; runtimeId = @($n | Where-Object automationId -eq 'AddButton')[0].runtimeId; verb = 'invoke' }); Start-Sleep -Milliseconds 1200
    $n = Tree $h; $mine = @($n | Where-Object { $_.controlType -eq 'TabItem' -and $_.runtimeId -notin $before })
    if ($mine.Count -ne 1 -or -not $mine[0].selected) { throw 'the new tab is not the one in front' }
    $doc = @($n | Where-Object controlType -eq 'Document')[0]
    if ((Ask 'read' @{ handle = $h; runtimeId = $doc.runtimeId; what = 'Text' }).r.Trim()) { throw 'the new tab is not empty' }
    [void](Click $h $doc 'click the text area, foreground'); [void](TypeText $h 'cu45 live proof' 'type the text')
    [void](Key $h @(0x11, 0x10) 0x53 'ctrl+shift+s (Save as)')
    FillDialog $h "$dir\notepad-saved.txt"
    "  FILE exists: $(Test-Path "$dir\notepad-saved.txt"); text: [$(Get-Content -Raw "$dir\notepad-saved.txt" -ErrorAction SilentlyContinue)]"
  }
  if ($part -eq 'paint') {
    if (@(Get-Process mspaint -ErrorAction SilentlyContinue).Count) { throw 'the owner has Paint open: not touched' }
    Add-Type -AssemblyName System.Drawing
    $b = [System.Drawing.Bitmap]::new(220, 120); $g = [System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::Red); $g.Dispose(); $b.Save("$dir\cu45-red.bmp", [System.Drawing.Imaging.ImageFormat]::Bmp); $b.Dispose()
    $w = (Ask 'launch' @{ exe = 'mspaint.exe'; title = 'Paint' }).r; $h = [string]$w.handle; "  opened $($w.process) $h, title [$($w.title)]"; Start-Sleep -Seconds 2
    [void](Key $h @(0x11) 0x4F 'ctrl+o (File, Open)')
    FillDialog $h "$dir\cu45-red.bmp"; Start-Sleep -Seconds 1
    "  Paint's title now: [$(@((Ask 'windows').r | Where-Object handle -eq $h)[0].title)]"
    [void](Ask 'close' @{ handle = $h; pid = $w.pid } 'close the Paint window this run opened')
  }
  if ($part -like 'form*') {
    $kind, $place = $part.Substring(4) -split '-'
    & { foreach ($focus in 'password', 'plain') { foreach ($route in 'background', 'foreground') {
      $state = "$dir\state.txt"; Remove-Item $state -ErrorAction SilentlyContinue
      $form = Start-Process powershell.exe -PassThru -NoNewWindow -ArgumentList "-NoProfile -STA -ExecutionPolicy Bypass -File `"$dir\form.ps1`" $kind $focus"
      $cover = $null
      try {
        for ($i = 0; $i -lt 60 -and -not (Test-Path $state); $i++) { Start-Sleep -Milliseconds 200 }
        $w = @((Ask 'windows').r | Where-Object { $_.pid -eq $form.Id -and $_.title -eq 'cu45 form' })[0]; $h = [string]$w.handle
        # its box gets the focus as a person gives it: a real click, through the helper
        $x = if ($focus -eq 'password') { 45 } else { 95 }
        $c = Inp $h 'click' (@{ at = @{ x = 100; y = $x }; button = 'left'; count = 1 } + $F) ''
        if (-not $c.ok) { "  could not click the box: $($c.e.message)" }
        if ($place -eq 'behind') {
          $cover = Cover @{ x = 300; y = 300 } $false
        }
        $infront = if ([string][I45]::GetForegroundWindow().ToInt64() -eq $h) { 'in front' } else { 'behind' }
        $more = if ($route -eq 'foreground') { $F } else { @{} }
        $a = TypeText $h 'zz9' '' $more; Start-Sleep -Milliseconds 500
        $said = if ($a.ok) { "SENT by $($a.r.route)$(if ($a.r.focusWarning) { ', WARNED: ' + $a.r.focusWarning })" } else { "REFUSED $($a.e.code): $($a.e.message)" }
        "  $kind form $infront, focus in $focus box, type route $route, no ref -> $said | $(Held)"
      } finally { foreach ($p in $form, $cover) { if ($p) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } } }
    } } }
  }
} catch { "FAILED: $($_.Exception.Message) $($_.ScriptStackTrace)" }
finally {
  if ($part -eq 'notepad' -and $w -and $mine.Count -eq 1) {
    # close this run's own tab only when it is saved and in front, then end the Notepad this run started: Windows brings the owner's tabs back
    $t = @((Tree $h) | Where-Object { $_.runtimeId -eq $mine[0].runtimeId -and $_.selected })[0]
    if ($t -and (Test-Path "$dir\notepad-saved.txt")) { [void](Key $h @(0x11) 0x57 'ctrl+w on this run''s own saved tab'); Start-Sleep -Milliseconds 800 }
    "  this run's tab is gone: $(-not @((Tree $h) | Where-Object { $_.runtimeId -eq $mine[0].runtimeId }))"
    Stop-Process -Id $w.pid -Force -ErrorAction SilentlyContinue
  }
  $wr.WriteLine('{"id":0,"m":"quit","p":{}}'); Start-Sleep -Milliseconds 500; Stop-Process -Id $helper.Id -Force -ErrorAction SilentlyContinue; $srv.Stop()
  [Environment]::TickCount | Set-Content "$dir\ended.txt"
}
"done"
