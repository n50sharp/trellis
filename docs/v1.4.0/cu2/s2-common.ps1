# cu2 spike, scratch only (never product code). Runs in the owner's session (one-off /IT task, R75 method).
# Shared helpers: log, own-window launch/find/close, UIA find + redacted tree dump, Excel object model read (verifier only).
. (Join-Path $PSScriptRoot 's2-native.ps1')
$script:Sc = $PSScriptRoot
$UA = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]
function L([string]$s){ $line = "$(Get-Date -Format 'HH:mm:ss.fff') $s"; Add-Content -Path $script:LogPath -Value $line -Encoding UTF8 }
function Top-Windows { $UA::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition) }
function Win-Table { $h=@{}; foreach($w in (Top-Windows)){ try{ $c=$w.Current; if($c.NativeWindowHandle){ $h[[string]$c.NativeWindowHandle]=@{ name=$c.Name; pid=$c.ProcessId; cls=$c.ClassName; el=$w } } }catch{} }; $h }
function El-FromHandle($h){ try { $UA::FromHandle([IntPtr][int64]$h) } catch { $null } }
# Own-window rules: Notepad/Excel windows are matched by our scratch file name (cu2-...), Calculator by class + the
# CalculatorApp pid we started, Earth by class + the pid we started. The owner's windows are never matched.
function Find-Own([string]$app,[hashtable]$st){
  foreach($w in (Top-Windows)){ try{ $c=$w.Current
    switch($app){
      'notepad' { if($c.ClassName -eq 'Notepad' -and $c.Name -like 'cu2-np*'){ return $w } }
      'excel'   { if($c.ClassName -eq 'XLMAIN' -and $c.Name -like 'cu2-grid*'){ return $w } }
      'calc'    { if($c.ClassName -eq 'ApplicationFrameWindow' -and $c.Name -eq 'Calculator'){ return $w } }
      'earth'   { if($c.ClassName -like 'Qt5*' -and $c.Name -eq 'Google Earth Pro' -and $st -and $c.ProcessId -eq $st.earth_pid){ return $w } }
    } }catch{} }
  $null
}
function By-Id($root,[string]$id){ $root.FindFirst($TS::Descendants, [System.Windows.Automation.PropertyCondition]::new($UA::AutomationIdProperty, $id)) }
function By-NameType($root,[string]$name,$type){
  $c=[System.Windows.Automation.AndCondition]::new([System.Windows.Automation.PropertyCondition]::new($UA::NameProperty,$name),[System.Windows.Automation.PropertyCondition]::new($UA::ControlTypeProperty,$type))
  $root.FindFirst($TS::Descendants,$c)
}
function By-Type($root,$type){ $root.FindAll($TS::Descendants,[System.Windows.Automation.PropertyCondition]::new($UA::ControlTypeProperty,$type)) }
function Centre($el){ $r=$el.Current.BoundingRectangle; @([int]($r.X+$r.Width/2),[int]($r.Y+$r.Height/2)) }
function Hwnd-Of($el){ # nearest ancestor (or self) that owns a native window handle
  $w=[System.Windows.Automation.TreeWalker]::RawViewWalker; $e=$el
  for($i=0;$i -lt 30 -and $e;$i++){ try{ $h=$e.Current.NativeWindowHandle; if($h){ return [IntPtr][int64]$h } }catch{}; try{ $e=$w.GetParent($e) }catch{ return [IntPtr]::Zero } }
  [IntPtr]::Zero
}
function Pat($el,$p){ try { $el.GetCurrentPattern($p) } catch { $null } }
function Fg-Text([IntPtr]$target){ $fg=[Cu2N]::GetForegroundWindow(); "fg=$([Cu2N]::ClassOf($fg))$(if($fg -eq $target){'(TARGET)'}else{''})" }
# Redacted UIA tree dump for discovery: names under tab/tree/list items and long names are hidden (owner files, places, recent files).
function Dump-Tree($root,[int]$maxDepth=7,[int]$maxNodes=350){
  $w=[System.Windows.Automation.TreeWalker]::ControlViewWalker; $out=New-Object System.Collections.Generic.List[string]; $n=0
  function Walk($e,[int]$d,[bool]$hide){
    if($script:dn -ge $maxNodes -or $d -gt $maxDepth){ return }
    try{ $c=$e.Current }catch{ return }
    $script:dn++
    $t=$c.ControlType.ProgrammaticName -replace 'ControlType\.',''
    $h2 = $hide -or ($t -in 'TabItem','TreeItem','ListItem','Hyperlink')
    $nm=[string]$c.Name; if($nm -notmatch 'cu2' -and ($h2 -or $nm.Length -gt 48)){ $nm = if($nm){'<hidden>'}else{''} }
    $pats=(@($e.GetSupportedPatterns() | % { $_.ProgrammaticName -replace 'PatternIdentifiers\.Pattern','' -replace 'Pattern$','' }) -join '+')
    $r=$c.BoundingRectangle; $hw= if($c.NativeWindowHandle){" hwnd=$($c.NativeWindowHandle)"}else{''}
    $out.Add(("  "*$d)+"$t name='$nm' id='$($c.AutomationId)' cls='$($c.ClassName)'$hw rect=$([int]$r.X),$([int]$r.Y),$([int]$r.Width)x$([int]$r.Height) pats=$pats")
    try{ $k=$w.GetFirstChild($e) }catch{ $k=$null }
    while($k){ Walk $k ($d+1) $h2; try{ $k=$w.GetNextSibling($k) }catch{ $k=$null } }
  }
  $script:dn=0; Walk $root 0 $false; $out
}
# State file: which windows/processes this spike opened (so the close step closes only those).
function St-Load { $p=Join-Path $script:Sc 'cu2-state.json'; if(Test-Path $p){ $j=Get-Content $p -Raw | ConvertFrom-Json; $h=@{}; $j.psobject.Properties | % { $h[$_.Name]=$_.Value }; $h } else { @{} } }
function St-Save($h){ $h | ConvertTo-Json | Set-Content (Join-Path $script:Sc 'cu2-state.json') -Encoding UTF8 }
function Wait-Own([string]$app,$st,[int]$timeoutS){ $dl=(Get-Date).AddSeconds($timeoutS); while((Get-Date) -lt $dl){ $w=Find-Own $app $st; if($w){ return $w }; Start-Sleep -Milliseconds 400 }; $null }
function Launch([string]$app){
  $st=St-Load; $sw=[Diagnostics.Stopwatch]::StartNew()
  switch($app){
    'notepad' { $f=Join-Path $script:Sc 'cu2-np.txt'
      if(-not (Test-Path $f)){ $lines=1..200 | % { 'line {0:D3} alpha beta gamma delta epsilon zeta eta theta' -f $_ }; Set-Content $f $lines -Encoding ASCII }
      Start-Process notepad.exe -ArgumentList "`"$f`"" }
    'calc'    { if(@(Get-Process CalculatorApp -ErrorAction SilentlyContinue).Count){ L "calc already running: not mine, stop"; return $null }; Start-Process calc.exe }
    'earth'   { if(@(Get-Process googleearth -ErrorAction SilentlyContinue).Count){ L "earth already running: not mine, stop"; return $null }
      $p=Start-Process 'C:\Program Files\Google\Google Earth Pro\client\googleearth.exe' -PassThru; $st.earth_pid=$p.Id; St-Save $st }
    'excel'   { $xp=@(Get-Process excel -ErrorAction SilentlyContinue); if($xp.Count -and -not ($xp.Count -eq 1 -and $st.excel_pid -and $xp[0].Id -eq [int]$st.excel_pid)){ L "excel already running: not mine, stop"; return $null }
      if($xp.Count){ L "excel pid $($xp[0].Id) is the one this spike started (no window): the file opens in it" }
      $f=Join-Path $script:Sc 'cu2-grid.csv'
      if(-not (Test-Path $f)){ $rows=@('h1,h2,h3,h4,h5') + (1..80 | % { "r$_,$($_*2),$($_*3),$($_*4),x$_" }); Set-Content $f $rows -Encoding ASCII }
      Start-Process 'C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE' -ArgumentList "`"$f`"" }
  }
  $w=Wait-Own $app $st 45
  if($w){ $c=$w.Current; L "launch $app window after $($sw.ElapsedMilliseconds) ms hwnd=$($c.NativeWindowHandle) cls=$($c.ClassName) pid=$($c.ProcessId) rect=$([Cu2N]::RectText([IntPtr][int64]$c.NativeWindowHandle)) $(Fg-Text ([IntPtr][int64]$c.NativeWindowHandle))"
    if($app -eq 'calc'){ $st.calc_pid=@(Get-Process CalculatorApp -ErrorAction SilentlyContinue)[0].Id; St-Save $st }
    if($app -eq 'excel'){ $st.excel_pid=$c.ProcessId; St-Save $st } }
  else { L "launch ${app}: no own window within 45 s" }
  $w
}
# Excel's own object model through the grid window (AccessibleObjectFromWindow OBJID_NATIVEOM). Verifier only: reads
# ActiveCell, Selection, ScrollRow, values of OUR workbook. Nothing is written through it except the final close.
if (-not ('Cu2Xl' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class Cu2Xl {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid iid, [MarshalAs(UnmanagedType.IDispatch)] out object o);
  public static object Window(IntPtr excel7) { Guid g = new Guid("00020400-0000-0000-C000-000000000046"); object o; int hr = AccessibleObjectFromWindow(excel7, 0xFFFFFFF0, ref g, out o); return hr == 0 ? o : null; }
}
'@
}
function Xl-Grid([IntPtr]$top){ foreach($part in ([Cu2N]::Children($top) -split ' \| ')){ $f=$part -split ':'; if($f[1] -eq 'EXCEL7'){ return [IntPtr][int64]$f[0] } }; [IntPtr]::Zero }
# The read runs in a second runspace with a time limit: a posted click can leave Excel in a state where an
# object-model call does not return (seen in the first background run). A read that times out is reported as such.
function Xl-Read([IntPtr]$grid,[int]$ms=6000){
  $ps=[powershell]::Create(); [void]$ps.AddScript({ param($g)
    try{ $w=[Cu2Xl]::Window([IntPtr][int64]$g); if(-not $w){ return 'xl-read: no object' }
      $rs=$w.RangeSelection; if($null -eq $rs){ return 'om-null (object model gives nothing: Excel is busy, e.g. a cell is being edited)' }
      "active=$($w.ActiveCell.Address($false,$false)) sel=$($rs.Address($false,$false)) scrollrow=$($w.ScrollRow) B2='$($w.ActiveSheet.Range('B2').Text)' A3='$($w.ActiveSheet.Range('A3').Text)'"
    }catch{ "xl-read failed: $($_.Exception.Message)" } }).AddArgument([int64]$grid)
  $h=$ps.BeginInvoke(); if($h.AsyncWaitHandle.WaitOne($ms)){ $r=$ps.EndInvoke($h); $ps.Dispose(); "$r" } else { "xl-read TIMEOUT (object-model call did not return in $ms ms)" }
}
# Object-model writes used only to reset OUR workbook between rows (select a cell, scroll to the top), same time limit.
function Xl-Exec([IntPtr]$grid,[string]$body,[int]$ms=6000){
  $ps=[powershell]::Create(); [void]$ps.AddScript("param(`$g) try{ `$w=[Cu2Xl]::Window([IntPtr][int64]`$g); $body; 'ok' }catch{ 'failed: ' + `$_.Exception.Message }").AddArgument([int64]$grid)
  $h=$ps.BeginInvoke(); if($h.AsyncWaitHandle.WaitOne($ms)){ $r=$ps.EndInvoke($h); $ps.Dispose(); "$r" } else { "TIMEOUT $ms ms" }
}
