# cu2 spike (card t_b8cb25af), scratch only. Runs in the owner's session (one-off /IT task). Per app x action x route it
# writes one ROW line: DELIVERED (a UIA read, an Excel object-model read or a picture shows the app did it) or
# NOT-DELIVERED / REFUSED with the exact reason. Routes: L4 UIA pattern, L3 PostMessage to the child HWND under the point,
# L2 SetForegroundWindow, L1 SendInput (L2/L1 only with -Routes containing them: they take focus / move the real mouse).
param([string]$Log,[string]$App,[string]$Routes='L4,L3')
$script:LogPath=$Log; . (Join-Path $PSScriptRoot 's2-common.ps1'); . (Join-Path $PSScriptRoot 's2-thumb.ps1')
$R=$Routes -split ','
$st=St-Load
$script:selfTick=0
function Quiet { $t=[Cu2N]::LastInputTick(); $i=[Cu2N]::IdleMs(); if($i -ge 2000 -or $t -eq $script:selfTick){ return $true }; L "SKIP user_active idle_ms=$i (someone used the keyboard or mouse in the last 2 s)"; $false }
$script:fgb=''
function Pre { $script:fgb=(Fg-Text $script:top) -replace '^fg=','' }
function Row($app,$action,$target,$route,$call,$verdict,$ev){
  $c=[Cu2N]::CursorText()
  L "ROW app=$app action=$action target=$target route=$route verdict=$verdict | call: $call | evidence: $ev | cursor=$c idle_ms=$([Cu2N]::IdleMs()) fg_before=$($script:fgb) $(Fg-Text $script:top)"
  $script:fgb=''
}
# Generic L3 / L1 act. $p1/$p2 are screen points. For keys, $kh is the window that should get the key messages.
function Act([string]$route,[string]$kind,$p1,$p2,$arg,[IntPtr]$kh){
  if(-not (Quiet)){ return 'skipped: user_active' }
  Pre; if($script:dbg){ L "dbg act $route $kind start" }
  if($route -eq 'L3'){
    switch -regex ($kind){
      '^(click|double|right)$' { $h=[Cu2N]::DeepChild($script:top,$p1[0],$p1[1]); return "child=$([Cu2N]::ClassOf($h)) $([Cu2N]::PostClick($h,$p1[0],$p1[1],$kind))" }
      '^drag$'  { $h=[Cu2N]::DeepChild($script:top,$p1[0],$p1[1]); return "child=$([Cu2N]::ClassOf($h)) $([Cu2N]::PostDrag($h,$p1[0],$p1[1],$p2[0],$p2[1],12,15))" }
      '^wheel$' { $h=[Cu2N]::DeepChild($script:top,$p1[0],$p1[1]); return "child=$([Cu2N]::ClassOf($h)) $([Cu2N]::PostWheel($h,$p1[0],$p1[1],[int]$arg))" }
      '^chars$' { return "to=$([Cu2N]::ClassOf($kh)) $([Cu2N]::PostChars($kh,[string]$arg))" }
      '^key$'   { return "to=$([Cu2N]::ClassOf($kh)) $([Cu2N]::PostKey($kh,[int]$arg,$false))" }
      '^ctrlkey$' { return "to=$([Cu2N]::ClassOf($kh)) $([Cu2N]::PostKey($kh,[int]$arg,$true))" }
      '^hold$'  { return "to=$([Cu2N]::ClassOf($kh)) $([Cu2N]::PostKeyHold($kh,[int]$arg,25,40))" }
    }
  }
  if($route -eq 'L1'){
    $front=[Cu2N]::Front($script:top); $orig=[Cu2N]::CursorText() -split ','
    if($front -notmatch 'is_target=True'){ return "REFUSED-front: $front" }
    $r = switch -regex ($kind){
      '^(click|double|right)$' { [Cu2N]::SiClick($p1[0],$p1[1],$kind) }
      '^drag$'  { [Cu2N]::SiDrag($p1[0],$p1[1],$p2[0],$p2[1],12) }
      '^wheel$' { [Cu2N]::SiWheel($p1[0],$p1[1],[int]$arg) }
      '^chars$' { [Cu2N]::SiText([string]$arg) }
      '^key$'   { [Cu2N]::SiKey([int]$arg,$false) }
      '^ctrlkey$' { [Cu2N]::SiKey([int]$arg,$true) }
      '^hold$'  { [Cu2N]::SiKeyHold([int]$arg,1000) }
    }
    Start-Sleep -Milliseconds 60; [void][Cu2N]::SetCursorPos([int]$orig[0],[int]$orig[1]); $script:selfTick=[Cu2N]::LastInputTick()
    return "$front; SendInput $r; cursor put back"
  }
  "unknown route $route"
}
function Rt([string]$x){ if($x -eq 'L4'){ Pre }; $R -contains $x }
function MouseRoutes { @($R | ? { $_ -in 'L3','L1' }) }

$w=Find-Own $App $st
if(-not $w){ L "no own $App window: run s2-discover.ps1 first"; return }
$script:top=[IntPtr][int64]$w.Current.NativeWindowHandle
L "spike $App routes=$Routes top=$($script:top) cls=$($w.Current.ClassName) rect=$([Cu2N]::RectText($script:top)) idle_ms=$([Cu2N]::IdleMs()) desktop=$([Cu2N]::InputDesktopName()) $(Fg-Text $script:top) cursor=$([Cu2N]::CursorText())"
if(Rt 'L2'){ L "L2 bring to front: $([Cu2N]::Front($script:top))"; Start-Sleep -Milliseconds 400 }

# ------------------------------------------------------------------ Notepad (our tab cu2-np.txt only)
if($App -eq 'notepad'){
  $SIP=[System.Windows.Automation.SelectionItemPattern]::Pattern; $VP=[System.Windows.Automation.ValuePattern]::Pattern; $TP=[System.Windows.Automation.TextPattern]::Pattern
  $EP=[System.Windows.Automation.TextPatternRangeEndpoint]
  $orig=(Get-Content (Join-Path $script:Sc 'cu2-np.txt')) -join "`r"
  function Doc { foreach($d in (By-Type $w $CT::Document)){ try{ if($d.Current.ClassName -eq 'RichEditD2DPT' -and -not $d.Current.IsOffscreen){ return $d } }catch{} }; $null }
  function Mine { # our tab selected and the visible document holds our text: else no write
    if($w.Current.Name -notlike 'cu2-np*'){ foreach($t in (By-Type $w $CT::TabItem)){ if($t.Current.Name -like 'cu2-np*'){ (Pat $t $SIP).Select(); Start-Sleep -Milliseconds 500 } } }
    $d=Doc; if(-not $d -or $w.Current.Name -notlike 'cu2-np*'){ return $null }
    $v=(Pat $d $VP).Current.Value; if(-not $v.StartsWith('line 001 alpha') -and -not $v.Contains('line 001 alpha')){ L "guard: visible document is not ours, stop"; return $null }; $d }
  function Reset { $d=Mine; if(-not $d){ throw 'not our tab' }; $vp=Pat $d $VP; if($vp.Current.Value -ne $orig){ $vp.SetValue($orig); Start-Sleep -Milliseconds 300 }
    $tp=Pat $d $TP; $r=$tp.DocumentRange.Clone(); [void]$r.MoveEndpointByRange($EP::End,$r,$EP::Start); $r.Select(); $r.ScrollIntoView($true); Start-Sleep -Milliseconds 300; $d }
  function Caret($d){ $tp=Pat $d $TP; $s=$tp.GetSelection()[0]; $pre=$tp.DocumentRange.Clone(); [void]$pre.MoveEndpointByRange($EP::End,$s,$EP::Start); @($pre.GetText(-1).Length, $s.GetText(200)) }
  function FirstVisible($d){ $tp=Pat $d $TP; ($tp.GetVisibleRanges()[0].GetText(12)) -replace "`r|`n",' ' }
  function MenuOpen { $n=0; foreach($m in (By-Type $UA::RootElement $CT::MenuItem)){ try{ $nm=$m.Current.Name; if($nm -in 'Copy','Paste','Select all','Cut','Close tab','New tab','Undo'){ $n++ } }catch{} }; $n }
  $d=Reset; $dr=$d.Current.BoundingRectangle; $dh=Hwnd-Of $d
  L "doc hwnd=$dh cls=$([Cu2N]::ClassOf($dh)) rect=$([int]$dr.X),$([int]$dr.Y),$([int]$dr.Width)x$([int]$dr.Height)"
  # points: line 3, about 70 px in (inside the word 'alpha' region); a later line for drags
  $tp=Pat $d $TP; $l3=$tp.DocumentRange.Clone(); [void]$l3.Move([System.Windows.Automation.Text.TextUnit]::Line,2); $l3.ExpandToEnclosingUnit([System.Windows.Automation.Text.TextUnit]::Word)
  $rr=$l3.GetBoundingRectangles(); $lh= if($rr.Count){ [int]$rr[0].Height }else{ 20 }; $ly= if($rr.Count){ [int]($rr[0].Y+$rr[0].Height/2) }else{ [int]$dr.Y+50 }
  $pW=@([int]($dr.X+120),$ly); $pA=@([int]($dr.X+8),[int]($ly-$lh)); $pB=@([int]($dr.X+300),[int]($ly+2*$lh)); $pC=@([int]($dr.X+$dr.Width/2),[int]($dr.Y+$dr.Height/2))
  L "points: word=$($pW -join ',') dragA=$($pA -join ',') dragB=$($pB -join ',') centre=$($pC -join ',') line_h=$lh"
  # click at a point
  if(Rt 'L4'){ $d=Reset; $c0=Caret $d; (Pat $d $TP).RangeFromPoint([System.Windows.Point]::new($pW[0],$pW[1])).Select(); Start-Sleep -Milliseconds 300; $c=Caret $d
    Row notepad click point L4 'TextPattern.RangeFromPoint().Select()' $(if($c[0] -gt 0){'DELIVERED'}else{'NOT-DELIVERED'}) "caret $($c0[0]) -> $($c[0])" }
  foreach($rt in MouseRoutes){ $d=Reset; $c0=Caret $d; $call=Act $rt click $pW; Start-Sleep -Milliseconds 600; $c=Caret $d
    Row notepad click point $rt $call $(if($c[0] -gt 0){'DELIVERED'}else{'NOT-DELIVERED'}) "caret $($c0[0]) -> $($c[0])" }
  # click at an element centre: the File menu item (WinUI part of Notepad, not the RichEdit window)
  $file=By-NameType $w 'File' $CT::MenuItem; $pF=Centre $file; $ECP=[System.Windows.Automation.ExpandCollapsePattern]::Pattern
  if(Rt 'L4'){ $ec=Pat $file $ECP; $ec.Expand(); Start-Sleep -Milliseconds 700; $s=$ec.Current.ExpandCollapseState; $m=MenuOpen; $ec.Collapse(); Start-Sleep -Milliseconds 400
    Row notepad click "element(File menu)" L4 'ExpandCollapse.Expand()' $(if("$s" -eq 'Expanded' -or $m -gt 0){'DELIVERED'}else{'NOT-DELIVERED'}) "state=$s menu_items_seen=$m" }
  foreach($rt in MouseRoutes){ $call=Act $rt click $pF; Start-Sleep -Milliseconds 800; $ec=Pat $file $ECP; $s=$ec.Current.ExpandCollapseState; $m=MenuOpen
    Row notepad click "element(File menu)" $rt $call $(if("$s" -eq 'Expanded' -or $m -gt 0){'DELIVERED'}else{'NOT-DELIVERED'}) "state=$s menu_items_seen=$m"
    if("$s" -eq 'Expanded'){ $ec.Collapse(); Start-Sleep -Milliseconds 400 } }
  # double-click a word
  if(Rt 'L4'){ $d=Reset; $r=(Pat $d $TP).RangeFromPoint([System.Windows.Point]::new($pW[0],$pW[1])); $r.ExpandToEnclosingUnit([System.Windows.Automation.Text.TextUnit]::Word); $r.Select(); Start-Sleep -Milliseconds 300; $c=Caret $d
    Row notepad double point L4 'RangeFromPoint+ExpandToEnclosingUnit(Word)+Select' $(if($c[1].Trim().Length -gt 1){'DELIVERED'}else{'NOT-DELIVERED'}) "selection='$($c[1].Trim())'" }
  foreach($rt in MouseRoutes){ $d=Reset; $call=Act $rt double $pW; Start-Sleep -Milliseconds 600; $c=Caret $d
    Row notepad double point $rt $call $(if($c[1].Trim().Length -gt 1 -and $c[1].Trim() -notmatch '\s'){'DELIVERED'}else{'NOT-DELIVERED'}) "selection='$($c[1].Trim())'" }
  # right-click: a context menu
  if(Rt 'L4'){ Row notepad right point L4 'none' 'NO-ROUTE' 'UIA has no pattern that opens a context menu' }
  foreach($rt in MouseRoutes){ $d=Reset; $m0=MenuOpen; $call=Act $rt right $pW; Start-Sleep -Milliseconds 900; $m=MenuOpen
    Row notepad right point $rt $call $(if($m -gt $m0){'DELIVERED'}else{'NOT-DELIVERED'}) "menu items (Copy/Paste/Select all...) before=$m0 after=$m"
    if($m -gt $m0){ [void][Cu2N]::PostKey($dh,0x1B,$false); Start-Sleep -Milliseconds 500; L "context menu after Escape posted: items=$(MenuOpen)" } }
  # type
  if(Rt 'L4'){ $d=Reset; (Pat $d $VP).SetValue("cu2typed $orig"); Start-Sleep -Milliseconds 300; $v=(Pat $d $VP).Current.Value
    Row notepad type text L4 'ValuePattern.SetValue (replaces the whole text)' $(if($v.StartsWith('cu2typed')){'DELIVERED'}else{'NOT-DELIVERED'}) "value starts '$($v.Substring(0,20))'" }
  foreach($rt in MouseRoutes){ $d=Reset; $call=Act $rt chars $null $null 'cu2typed ' $dh; Start-Sleep -Milliseconds 600; $v=(Pat $d $VP).Current.Value
    Row notepad type text $rt $call $(if($v.StartsWith('cu2typed')){'DELIVERED'}else{'NOT-DELIVERED'}) "value starts '$($v.Substring(0,20))'" }
  # ctrl+a
  if(Rt 'L4'){ $d=Reset; (Pat $d $TP).DocumentRange.Select(); Start-Sleep -Milliseconds 300; $c=Caret $d
    Row notepad "key ctrl+a" - L4 'DocumentRange.Select()' $(if($c[1].Length -ge 199){'DELIVERED'}else{'NOT-DELIVERED'}) "selected_chars(first 200 read)=$($c[1].Length)" }
  foreach($rt in MouseRoutes){ $d=Reset; $call=Act $rt ctrlkey $null $null 0x41 $dh; Start-Sleep -Milliseconds 600; $c=Caret $d
    Row notepad "key ctrl+a" - $rt $call $(if($c[1].Length -ge 199){'DELIVERED'}else{'NOT-DELIVERED'}) "selected_chars(first 200 read)=$($c[1].Length) value_changed=$((Pat $d $VP).Current.Value -ne $orig)" }
  # Enter
  if(Rt 'L4'){ Row notepad "key Enter" - L4 'none' 'NO-ROUTE' 'no key pattern in UIA (the same effect only by ValuePattern.SetValue)' }
  foreach($rt in MouseRoutes){ $d=Reset; $call=Act $rt key $null $null 0x0D $dh; Start-Sleep -Milliseconds 600; $v=(Pat $d $VP).Current.Value
    Row notepad "key Enter" - $rt $call $(if($v -match '^\r?\n?line 001' -and $v.Length -gt $orig.Length){'DELIVERED'}else{'NOT-DELIVERED'}) "length $($orig.Length) -> $($v.Length), first chars='$(($v.Substring(0,10)) -replace "`r",'\r' -replace "`n",'\n')'" }
  # scroll
  if(Rt 'L4'){ $d=Reset; $f0=FirstVisible $d; $sp=Pat $d ([System.Windows.Automation.ScrollPattern]::Pattern)
    if($sp){ $sp.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount,[System.Windows.Automation.ScrollAmount]::LargeIncrement); $how='ScrollPattern.Scroll(LargeIncrement)' } else { $r=(Pat $d $TP).DocumentRange.Clone(); [void]$r.Move([System.Windows.Automation.Text.TextUnit]::Line,150); $r.ScrollIntoView($true); $how='no ScrollPattern; TextRange.ScrollIntoView(line 151)' }
    Start-Sleep -Milliseconds 500; $f=FirstVisible $d; Row notepad scroll centre L4 $how $(if($f -ne $f0){'DELIVERED'}else{'NOT-DELIVERED'}) "first visible '$f0' -> '$f'" }
  foreach($rt in MouseRoutes){ $d=Reset; $f0=FirstVisible $d; $call=Act $rt wheel $pC $null -360; Start-Sleep -Milliseconds 700; $f=FirstVisible $d
    Row notepad scroll centre $rt $call $(if($f -ne $f0){'DELIVERED'}else{'NOT-DELIVERED'}) "first visible '$f0' -> '$f'" }
  # drag-select
  if(Rt 'L4'){ $d=Reset; $tp=Pat $d $TP; $a=$tp.RangeFromPoint([System.Windows.Point]::new($pA[0],$pA[1])); $b=$tp.RangeFromPoint([System.Windows.Point]::new($pB[0],$pB[1])); [void]$a.MoveEndpointByRange($EP::End,$b,$EP::Start); $a.Select(); Start-Sleep -Milliseconds 300; $c=Caret $d
    Row notepad drag "point to point" L4 'range between RangeFromPoint(a) and (b) .Select()' $(if($c[1].Length -gt 40){'DELIVERED'}else{'NOT-DELIVERED'}) "selected_chars=$($c[1].Length)" }
  foreach($rt in MouseRoutes){ $d=Reset; $call=Act $rt drag $pA $pB; Start-Sleep -Milliseconds 600; $c=Caret $d
    Row notepad drag "point to point" $rt $call $(if($c[1].Length -gt 40){'DELIVERED'}else{'NOT-DELIVERED'}) "selected_chars=$($c[1].Length)" }
  $d=Reset; L "notepad end: text restored=$((Pat $d $VP).Current.Value -eq $orig)"
}

# ------------------------------------------------------------------ Calculator
if($App -eq 'calc'){
  $IP=[System.Windows.Automation.InvokePattern]::Pattern
  function Susp { $p=@(Get-Process CalculatorApp -ErrorAction SilentlyContinue)[0]; if(-not $p){ return 'no CalculatorApp process' }; $t=@($p.Threads); "threads=$($t.Count) suspended=$(@($t | ? { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count) responding=$($p.Responding)" }
  function Res { $e=By-Id $w 'CalculatorResults'; if($e){ $e.Current.Name } else { 'CalculatorResults not found' } }
  function Btn($id){ By-Id $w $id }
  function Inv($id){ $b=Btn $id; if(-not $b){ throw "no $id" }; (Pat $b $IP).Invoke(); Start-Sleep -Milliseconds 400 }
  function Clr { Inv 'clearButton'; Res }
  L "calc state: $(Susp) results='$(Res)' frame children: $([Cu2N]::Children($script:top))"
  if((Susp) -match 'suspended=([1-9]\d*)' -and -not (Rt 'L2')){
    # Background state: try the two no-focus window moves; record whether the app wakes.
    $b7=$null
    Row calc "any (while suspended)" "element(num7Button)" L4 'FindFirst AutomationId=num7Button' 'REFUSED' "element not found; $(Susp)"
    $cwh=[IntPtr]::Zero; foreach($part in ([Cu2N]::TopOfPid([uint32](Get-Process CalculatorApp)[0].Id) -split ' \| ')){ $f=$part -split ':'; if($f[1] -eq 'Windows.UI.Core.CoreWindow'){ $cwh=[IntPtr][int64]$f[0] } }
    $fr=[Cu2N]::Rect($script:top); $pt=@([int](($fr[0]+$fr[2])/2),[int]($fr[1]+0.62*($fr[3]-$fr[1])))
    $h=[Cu2N]::DeepChild($script:top,$pt[0],$pt[1]); L "L3 while suspended: child under point=$([Cu2N]::ClassOf($h)); CoreWindow hwnd=$cwh parent=$([Cu2N]::ParentOf($cwh))"
    $call="to CoreWindow: $([Cu2N]::PostChars($cwh,'7'))"; Start-Sleep -Milliseconds 800
    Row calc "type '7' (while suspended)" CoreWindow L3 $call $(if((Res) -match 'Display is 7'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$(Res)' $(Susp)"
    L "no-focus wake 1: $([Cu2N]::RaiseNoActivate($script:top))"; Start-Sleep -Seconds 3; L "after wake 1: $(Susp) results='$(Res)' $(Fg-Text $script:top)"
    if((Susp) -match 'suspended=([1-9]\d*)'){ L "no-focus wake 2: $([Cu2N]::MinRestoreNoActivate($script:top))"; Start-Sleep -Seconds 3; L "after wake 2: $(Susp) results='$(Res)' $(Fg-Text $script:top)" }
    L "frame children now: $([Cu2N]::Children($script:top))"
  }
  if((Susp) -match 'suspended=0'){
    L "calc awake: $(Susp) results='$(Res)' (a queued '7' from the suspended state would show here)"
    $b7=Btn 'num7Button'; $b8=Btn 'num8Button'; $p7=Centre $b7; $p8=Centre $b8; $disp=Btn 'CalculatorResults'; $pD=Centre $disp
    $cw=Hwnd-Of $b7; L "num7 centre=$($p7 -join ',') hwnd-of-element=$cw cls=$([Cu2N]::ClassOf($cw)) child-under-point=$([Cu2N]::ClassOf([Cu2N]::DeepChild($script:top,$p7[0],$p7[1])))"
    if(Rt 'L4'){ [void](Clr); Inv 'num7Button'; $r=Res; Row calc click "element(num7Button)" L4 'InvokePattern.Invoke' $(if($r -match 'is 7$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    foreach($rt in MouseRoutes){ [void](Clr); $call=Act $rt click $p7; Start-Sleep -Milliseconds 700; $r=Res; Row calc click "element(num7Button) centre" $rt $call $(if($r -match 'is 7$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    # "at a point": same kind of click, the target HWND found only from the screen point (no UIA)
    foreach($rt in MouseRoutes){ [void](Clr); $call=Act $rt click $p8; Start-Sleep -Milliseconds 700; $r=Res; Row calc click "point(over 8)" $rt $call $(if($r -match 'is 8$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    if(Rt 'L4'){ [void](Clr); Inv 'num7Button'; Inv 'num7Button'; $r=Res; Row calc double "element(num7Button)" L4 'Invoke twice' $(if($r -match 'is 77$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    foreach($rt in MouseRoutes){ [void](Clr); $call=Act $rt double $p7; Start-Sleep -Milliseconds 700; $r=Res; Row calc double "element(num7Button) centre" $rt $call $(if($r -match 'is 77$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    function CtxMenu { $n=0; foreach($m in (By-Type $UA::RootElement $CT::MenuItem)){ try{ if($m.Current.Name -in 'Copy','Paste'){ $n++ } }catch{} }; $n }
    if(Rt 'L4'){ Row calc right "element(display)" L4 'none' 'NO-ROUTE' 'UIA has no pattern that opens a context menu' }
    foreach($rt in MouseRoutes){ [void](Clr); $m0=CtxMenu; $call=Act $rt right $pD; Start-Sleep -Milliseconds 900; $m=CtxMenu
      Row calc right "element(display) centre" $rt $call $(if($m -gt $m0){'DELIVERED'}else{'NOT-DELIVERED'}) "Copy/Paste menu items before=$m0 after=$m"
      if($m -gt $m0){ [void][Cu2N]::PostKey($cw,0x1B,$false); Start-Sleep -Milliseconds 500; L "menu after Escape: $(CtxMenu)" } }
    if(Rt 'L4'){ [void](Clr); foreach($id in 'num1Button','num2Button','plusButton','num3Button','equalButton'){ Inv $id }; $r=Res; Row calc "type 12+3=" - L4 'Invoke per button' $(if($r -match 'is 15$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    foreach($rt in MouseRoutes){ [void](Clr); $call=Act $rt chars $null $null '12+3=' $cw; Start-Sleep -Milliseconds 900; $r=Res; Row calc "type 12+3=" - $rt $call $(if($r -match 'is 15$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    foreach($rt in MouseRoutes){ [void](Clr); Inv 'num2Button'; Inv 'plusButton'; Inv 'num3Button'; $call=Act $rt key $null $null 0x0D $cw; Start-Sleep -Milliseconds 800; $r=Res; Row calc "key Enter (after 2+3 by L4)" - $rt $call $(if($r -match 'is 5$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    foreach($rt in MouseRoutes){ [void](Clr); Inv 'num9Button'; $call=Act $rt key $null $null 0x1B $cw; Start-Sleep -Milliseconds 800; $r=Res; Row calc "key Escape (after 9 by L4)" - $rt $call $(if($r -match 'is 0$'){'DELIVERED'}else{'NOT-DELIVERED'}) "results='$r'" }
    Row calc "ctrl+a, scroll, drag" - all 'none' 'N/A' 'Standard Calculator has no text to select, no scrollable list and nothing to drag'
    [void](Clr)
  } else { L "calc still suspended: $(Susp); the background routes stop here" }
}

# ------------------------------------------------------------------ Google Earth Pro
if($App -eq 'earth'){
  # close the Start-up Tips dialog (ours: we started this Earth) with its WindowPattern
  $tips=By-NameType $w 'Start-up Tips' $CT::Window; if($tips){ (Pat $tips ([System.Windows.Automation.WindowPattern]::Pattern)).Close(); Start-Sleep -Seconds 1; L "Start-up Tips closed: $(-not (By-NameType $w 'Start-up Tips' $CT::Window))" }
  $wr=[Cu2N]::Rect($script:top)
  function Ch([string]$name){ $e=By-NameType $w $name $CT::Pane; if($e){ [IntPtr][int64]$e.Current.NativeWindowHandle } else { [IntPtr]::Zero } }
  $rh=Ch 'RenderWidgetWindow'; $lp=Ch 'LeftPanelVSplitterWindow'; $tb=Ch 'toolbarFrameWindow'
  $rr=[Cu2N]::Rect($rh); $rc=@([int](($rr[0]+$rr[2])/2),[int](($rr[1]+$rr[3])/2)); $tr=[Cu2N]::Rect($tb)
  L "render hwnd=$rh rect=$($rr -join ',') toolbar=$($tr -join ',') leftpanel=$lp visible=$([Cu2N]::IsWindowVisible($lp)) window=$($wr -join ',')"
  # picture of the 3D view only (not the side panel): window-relative source rect, quarter size
  $sx=$rr[0]-$wr[0]; $sy=$rr[1]-$wr[1]; $sw=$rr[2]-$rr[0]; $sh=$rr[3]-$rr[1]
  function Pic { $i=''; $s=[Cu2Thumb]::Sig($script:top,$sx,$sy,$sw,$sh,[int]($sw/4),[int]($sh/4),[ref]$i); @{ s=$s; i=$i } }
  function Settle { $a=Pic; for($k=0;$k -lt 10;$k++){ Start-Sleep -Milliseconds 1500; $b=Pic; if([Cu2Thumb]::Changed($a.s,$b.s) -le 10){ return $b }; $a=$b }; L "settle: view still changing after 15 s"; $b }
  $p0=Settle; L "3D view picture (DWM thumbnail): $($p0.i)"
  # PrintWindow of the render window for comparison (cu1 saw a white globe)
  $bmp=New-Object System.Drawing.Bitmap($sw,$sh); $g=[System.Drawing.Graphics]::FromImage($bmp); $dc=$g.GetHdc(); $ok=[Cu2N]::PrintWindow($rh,$dc,2); $g.ReleaseHdc($dc); $g.Dispose()
  $set=@{}; for($x=0;$x -lt 24;$x++){ for($y=0;$y -lt 12;$y++){ $c=$bmp.GetPixel([int]($x*($sw-1)/23),[int]($y*($sh-1)/11)); $set["$([int]($c.R/32)),$([int]($c.G/32)),$([int]($c.B/32))"]=1 } }; $bmp.Dispose()
  L "same moment, PrintWindow(render, flags=2) returned $ok distinct_colours=$($set.Count)"
  # control: no action, same waits
  Start-Sleep -Milliseconds 2500; $pn=Pic; L "control (no action, 2.5 s): $([Cu2Thumb]::Diff($p0.s,$pn.s))"
  function ViewRow($action,$target,$rt,$call,$a,$b){ $ch=[Cu2Thumb]::Changed($a.s,$b.s); Row earth $action $target $rt $call $(if($ch -gt 60){'DELIVERED'}else{'NOT-DELIVERED'}) "3D view picture $([Cu2Thumb]::Diff($a.s,$b.s)) (DELIVERED if > 60 cells changed)" }
  if(Rt 'L4'){ Row earth "all actions" "3D view, toolbar, search box" L4 'none' 'NO-ROUTE' 'Qt in Earth exposes only native window panes to UIA: no buttons, no edit box, no patterns except Window' }
  # click at a point: first toolbar button (Hide Sidebar) -> the left panel window hides
  $pT=@([int]($tr[0]+14),[int](($tr[1]+$tr[3])/2))
  foreach($rt in MouseRoutes){ $v0=[Cu2N]::IsWindowVisible($lp); $lr0=[Cu2N]::RectText($lp); $call=Act $rt click $pT; Start-Sleep -Milliseconds 1200; $v=[Cu2N]::IsWindowVisible($lp); $lr=[Cu2N]::RectText($lp)
    Row earth click "point(toolbar first button: Hide Sidebar)" $rt $call $(if($v -ne $v0 -or $lr -ne $lr0){'DELIVERED'}else{'NOT-DELIVERED'}) "left panel visible $v0 -> $v, rect $lr0 -> $lr"
    if($v -ne $v0 -or $lr -ne $lr0){ [void](Act $rt click $pT); Start-Sleep -Milliseconds 1200; L "sidebar restore click: visible=$([Cu2N]::IsWindowVisible($lp))" } }
  # double-click at the element centre (RenderWidgetWindow pane): Earth zooms in
  foreach($rt in MouseRoutes){ $a=Settle; $call=Act $rt double $rc; Start-Sleep -Milliseconds 3000; $b=Pic; ViewRow double "element(RenderWidgetWindow) centre" $rt $call $a $b }
  # right-click at the centre: a popup menu window from Earth's process?
  foreach($rt in MouseRoutes){ $t0=[Cu2N]::TopOfPid([uint32]$w.Current.ProcessId); $call=Act $rt right $rc; Start-Sleep -Milliseconds 1200; $t1=[Cu2N]::TopOfPid([uint32]$w.Current.ProcessId)
    $new=@($t1 -split ' \| ' | ? { $_ -match ':vis:' -and ($t0 -split ' \| ') -notcontains $_ })
    $a=Pic; Row earth right "element(RenderWidgetWindow) centre" $rt $call $(if($new.Count){'DELIVERED'}else{'NOT-DELIVERED'}) "new visible top-level windows of Earth: $($new -join ' ; ')"
    foreach($n in $new){ $h=[IntPtr][int64](($n -split ':')[0]); [void][Cu2N]::PostKey($h,0x1B,$false) }; if($new.Count){ Start-Sleep -Milliseconds 600; L "after Escape to the popup: $(@(([Cu2N]::TopOfPid([uint32]$w.Current.ProcessId)) -split ' \| ' | ? { $_ -match ':vis:' }).Count) visible windows" } }
  # scroll (zoom out) on the 3D view
  foreach($rt in MouseRoutes){ $a=Settle; $call=Act $rt wheel $rc $null -360; Start-Sleep -Milliseconds 3000; $b=Pic; ViewRow scroll "element(RenderWidgetWindow) centre" $rt $call $a $b }
  # drag (pan) on the 3D view
  foreach($rt in MouseRoutes){ $a=Settle; $call=Act $rt drag $rc @(($rc[0]+400),($rc[1]+120)); Start-Sleep -Milliseconds 3000; $b=Pic; ViewRow drag "3D view centre -> +400,+120" $rt $call $a $b }
  # keys on the 3D view: hold Page Down (zoom out) / Left arrow (pan)
  foreach($rt in MouseRoutes){ $a=Settle; $call=Act $rt hold $null $null 0x25 $rh; Start-Sleep -Milliseconds 2500; $b=Pic; ViewRow "key Left arrow (held 1 s)" "RenderWidgetWindow" $rt $call $a $b }
  # type: click into the search box (top of the side panel), then characters to the window under that point
  $lr=[Cu2N]::Rect($lp); $pS=@([int]($lr[0]+200),[int]($lr[1]+40))
  $ssx=$lr[0]-$wr[0]; $ssy=$lr[1]-$wr[1]
  function PicS { $i=''; $s=[Cu2Thumb]::Sig($script:top,$ssx,$ssy,600,120,600,120,[ref]$i); @{ s=$s; i=$i } }
  foreach($rt in MouseRoutes){ $a=PicS; $call=Act $rt click $pS; Start-Sleep -Milliseconds 500; $sh2=[Cu2N]::DeepChild($script:top,$pS[0],$pS[1]); $call2=Act $rt chars $null $null 'cu2' $sh2; Start-Sleep -Milliseconds 1200; $b=PicS
    $ch=[Cu2Thumb]::Changed($a.s,$b.s)
    Row earth "type 'cu2' in search box" "point(side panel top +200,+40)" $rt "$call ; $call2" $(if($ch -gt 3){'DELIVERED (picture changed; text itself not readable)'}else{'NOT-DELIVERED'}) "search area picture $([Cu2Thumb]::Diff($a.s,$b.s))"
    if($ch -gt 3){ [void](Act $rt ctrlkey $null $null 0x41 $sh2); Start-Sleep -Milliseconds 300; [void](Act $rt key $null $null 0x08 $sh2); Start-Sleep -Milliseconds 800; $c=PicS; L "after ctrl+a + Backspace by $rt : $([Cu2Thumb]::Diff($a.s,$c.s)) vs before typing" } }
  Row earth "key Enter" "search box" all 'none' 'NOT-RUN' 'Enter would run a web search and fly the view; ctrl+a/Backspace were used to clear the box instead'
}

# ------------------------------------------------------------------ Excel (our cu2-grid.csv workbook only)
# Resets go through Excel's object model (select A1, scroll to the top), never through UIA Select: a first run showed
# UIA SelectionItem.Select on a cell brings Excel to the front (spike-excel-a0-indexbug.out.txt). L3 rows run first,
# L4 rows last, each with the foreground window before and after.
if($App -eq 'excel'){
  $g=Xl-Grid $script:top
  $grid=$w.FindFirst($TS::Descendants,[System.Windows.Automation.PropertyCondition]::new($UA::ClassNameProperty,'XLSpreadsheetGrid'))
  $SIP=[System.Windows.Automation.SelectionItemPattern]::Pattern; $VP=[System.Windows.Automation.ValuePattern]::Pattern
  function CellEl([string]$n){ $grid.FindFirst($TS::Descendants,[System.Windows.Automation.PropertyCondition]::new($UA::NameProperty,$n)) }
  function FB { $ps=[powershell]::Create(); [void]$ps.AddScript({ param($w) try{ $f=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'FormulaBar')); if($f){ $t=$f.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern); ($t.DocumentRange.GetText(40)) -replace "`r|`n",' ' } }catch{ "fb-failed: $($_.Exception.Message)" } }).AddArgument($w)
    $h=$ps.BeginInvoke(); if($h.AsyncWaitHandle.WaitOne(6000)){ $r=$ps.EndInvoke($h); $ps.Dispose(); "$r" } else { 'fb TIMEOUT 6 s' } }
  function Esc { [void][Cu2N]::PostKey($g,0x1B,$false); Start-Sleep -Milliseconds 300 }
  function Home { Esc; $r=Xl-Exec $g '$w.ActiveSheet.Range("A1").Select() | Out-Null; $w.ScrollRow=1; $w.ScrollColumn=1'; if($r -ne 'ok'){ L "home via object model: $r" }; Start-Sleep -Milliseconds 300; Xl-Read $g }
  function Rd { "$(Xl-Read $g) | formula bar='$(FB)'" }
  L "grid hwnd=$g cls=$([Cu2N]::ClassOf($g)) home: $(Home) $(Fg-Text $script:top)"
  $eC5=CellEl 'C5'; $pC5=Centre $eC5; $pB2=Centre (CellEl 'B2'); $pD6=Centre (CellEl 'D6'); $gr=[Cu2N]::Rect($g); $pPt=@([int]($gr[0]+420),[int]($gr[1]+260)); $pMid=@([int](($gr[0]+$gr[2])/2),[int](($gr[1]+$gr[3])/2))
  L "C5 element: name='$($eC5.Current.Name)' pats=$((@($eC5.GetSupportedPatterns() | % { $_.ProgrammaticName -replace 'PatternIdentifiers.Pattern','' })) -join '+')"
  L "points: C5=$($pC5 -join ',') B2=$($pB2 -join ',') D6=$($pD6 -join ',') rawpoint=$($pPt -join ',') child-under-C5=$([Cu2N]::ClassOf([Cu2N]::DeepChild($script:top,$pC5[0],$pC5[1]))) $(Fg-Text $script:top)"
  function Act-Read([string]$rd,[string]$key){ if($rd -match "$key=(\S+)"){ $Matches[1] } else { '' } }
  function XlMenus { @(([Cu2N]::TopOfPid([uint32]$w.Current.ProcessId)) -split ' \| ' | ? { $_ -match ':vis:' }) }
  foreach($rt in MouseRoutes){
    [void](Home); $call=Act $rt click $pC5; Start-Sleep -Milliseconds 700; $rd=Rd; Row excel click "element(cell C5) centre" $rt $call $(if((Act-Read $rd 'active') -eq 'C5'){'DELIVERED'}else{'NOT-DELIVERED'}) $rd
    [void](Home); $call=Act $rt click $pPt; Start-Sleep -Milliseconds 700; $rd=Rd; Row excel click "point(grid +420,+260)" $rt $call $(if((Act-Read $rd 'active') -notin '','A1'){'DELIVERED'}else{'NOT-DELIVERED'}) $rd
    [void](Home); $call=Act $rt drag $pB2 $pD6; Start-Sleep -Milliseconds 700; $rd=Rd; Row excel drag "element(B2) centre -> element(D6) centre" $rt $call $(if((Act-Read $rd 'sel') -eq 'B2:D6'){'DELIVERED'}else{'NOT-DELIVERED'}) $rd
    [void](Home); $w0=Rd; $call=Act $rt wheel $pMid $null -360; Start-Sleep -Milliseconds 700; $rd=Rd; Row excel scroll "grid centre" $rt $call $(if([int](Act-Read $rd 'scrollrow') -gt [int](Act-Read $w0 'scrollrow')){'DELIVERED'}else{'NOT-DELIVERED'}) "before: $w0 ; after: $rd"
    [void](Home); $call=Act $rt key $null $null 0x0D $g; Start-Sleep -Milliseconds 600; $rd=Rd; Row excel "key Enter" "A1 active" $rt $call $(if((Act-Read $rd 'active') -eq 'A2'){'DELIVERED'}else{'NOT-DELIVERED'}) $rd
    # type into A3 (selected through the object model) then Enter: (a) WM_CHAR only, (b) key-down/up pairs per character
    [void](Home); [void](Xl-Exec $g '$w.ActiveSheet.Range("A3").Select() | Out-Null'); Start-Sleep -Milliseconds 300
    $call=Act $rt chars $null $null "cu2$rt" $g; Start-Sleep -Milliseconds 500; $mid=Rd; $call2=Act $rt key $null $null 0x0D $g; Start-Sleep -Milliseconds 700; $rd=Rd
    Row excel "type 'cu2$rt' (WM_CHAR) + Enter" "cell A3" $rt "$call ; $call2" $(if($rd -match "A3='cu2$rt'"){'DELIVERED'}elseif($mid -match 'om-null'){'PARTIAL (edit mode entered)'}else{'NOT-DELIVERED'}) "after chars: $mid ; after Enter: $rd"; Esc
    if($rt -eq 'L3'){ [void](Home); [void](Xl-Exec $g '$w.ActiveSheet.Range("A3").Select() | Out-Null'); Start-Sleep -Milliseconds 300; Pre
      $call="to=EXCEL7 $([Cu2N]::PostKeysText($g,'cu2k'))"; Start-Sleep -Milliseconds 500; $mid=Rd; $call2=Act $rt key $null $null 0x0D $g; Start-Sleep -Milliseconds 700; $rd=Rd
      Row excel "type 'cu2k' (WM_KEYDOWN/UP per char) + Enter" "cell A3" L3 "$call ; $call2" $(if($rd -match "A3='cu2k'"){'DELIVERED'}elseif($mid -match 'om-null'){'PARTIAL (edit mode entered)'}else{'NOT-DELIVERED'}) "after keys: $mid ; after Enter: $rd"; Esc }
    [void](Home); $call=Act $rt ctrlkey $null $null 0x41 $g; Start-Sleep -Milliseconds 600; $rd=Rd; Row excel "key ctrl+a" "A1 active" $rt $call $(if((Act-Read $rd 'sel') -match ':'){'DELIVERED'}elseif($rd -match 'om-null'){'NOT-DELIVERED (ctrl not seen: the letter started cell editing)'}else{'NOT-DELIVERED'}) $rd; Esc
    [void](Home); $call=Act $rt double $pB2; Start-Sleep -Milliseconds 800; $rd=Rd
    Row excel double "element(cell B2) centre" $rt $call $(if($rd -match 'om-null'){'DELIVERED (in-cell edit mode)'}elseif((Act-Read $rd 'active') -eq 'B2'){'PARTIAL (B2 selected, no edit mode)'}else{'NOT-DELIVERED'}) $rd
    Esc; L "after Escape: $(Rd) $(Fg-Text $script:top)"
    [void](Home); $m0=XlMenus; $call=Act $rt right $pC5; Start-Sleep -Milliseconds 1200; $m1=XlMenus; $new=@($m1 | ? { $m0 -notcontains $_ })
    $ctx=$UA::RootElement.FindFirst($TS::Descendants,[System.Windows.Automation.PropertyCondition]::new($UA::NameProperty,'Insert...'))
    Row excel right "element(cell C5) centre" $rt $call $(if($new.Count -or $ctx){'DELIVERED'}else{'NOT-DELIVERED'}) "new visible Excel windows: $($new -join ' ; ') ; menu item 'Insert...' found=$([bool]$ctx) ; $(Rd)"
    if($new.Count -or $ctx){ Esc; foreach($n in $new){ [void][Cu2N]::PostKey([IntPtr][int64](($n -split ':')[0]),0x1B,$false) }; Start-Sleep -Milliseconds 600; L "after Escape: new windows left=$(@(XlMenus | ? { $m0 -notcontains $_ }).Count) $(Fg-Text $script:top)" }
  }
  if(Rt 'L4'){
    Row excel "double, right, ctrl+a, Enter" cell L4 'none' 'NO-ROUTE' 'no UIA pattern starts in-cell editing, opens a context menu, selects all or presses a key'
    [void](Home); $a3=CellEl 'A3'; Pre; $vp=Pat $a3 $VP; if($vp){ $vp.SetValue('cu2v'); Start-Sleep -Milliseconds 500; $rd=Rd; Row excel type "element(cell A3)" L4 'ValuePattern.SetValue' $(if($rd -match "A3='cu2v'"){'DELIVERED'}else{'NOT-DELIVERED'}) $rd } else { Row excel type "element(cell A3)" L4 'none' 'NO-ROUTE' 'cell has no ValuePattern' }
    [void](Home); $c60=CellEl 'A12'; Pre; $c60=$grid.FindFirst($TS::Descendants,[System.Windows.Automation.PropertyCondition]::new($UA::NameProperty,'A30')); 
    if($c60){ $sip=Pat $c60 ([System.Windows.Automation.ScrollItemPattern]::Pattern) } else { $sip=$null }
    if($sip){ $sip.ScrollIntoView(); Start-Sleep -Milliseconds 600; $rd=Rd; Row excel scroll "element(cell A30, off screen)" L4 'ScrollItemPattern.ScrollIntoView' $(if([int](Act-Read $rd 'scrollrow') -gt 1){'DELIVERED'}else{'NOT-DELIVERED'}) $rd } else { Row excel scroll "element(cell A30, off screen)" L4 'none' 'NOT-DELIVERED' "off-screen cell element found=$([bool]$c60) (UIA lists only realised cells), ScrollItemPattern=$([bool]$sip)" }
    [void](Home); Pre; $e=''; (Pat (CellEl 'B2') $SIP).Select(); foreach($n in 'C2','D2','B3','C3','D3','B4','C4','D4','B5','C5','D5','B6','C6','D6'){ try{ (Pat (CellEl $n) $SIP).AddToSelection() }catch{ $e=$_.Exception.Message } }; Start-Sleep -Milliseconds 500; $rd=Rd
    Row excel drag "cells B2..D6" L4 'SelectionItem.Select + AddToSelection x14' $(if((Act-Read $rd 'sel') -eq 'B2:D6'){'DELIVERED'}else{'NOT-DELIVERED'}) "$rd $(if($e){"error: $e"})"
    [void](Home); Pre; (Pat $eC5 $SIP).Select(); Start-Sleep -Milliseconds 400; $rd=Rd; Row excel click "element(cell C5)" L4 'SelectionItem.Select' $(if((Act-Read $rd 'active') -eq 'C5'){'DELIVERED'}else{'NOT-DELIVERED'}) $rd
    [void](Home); Pre; $ip=Pat $eC5 ([System.Windows.Automation.InvokePattern]::Pattern); if($ip){ $ip.Invoke(); Start-Sleep -Milliseconds 400; $rd=Rd; Row excel click "element(cell C5)" L4 'InvokePattern.Invoke' $(if((Act-Read $rd 'active') -eq 'C5'){'DELIVERED'}elseif($rd -match 'om-null'){'DELIVERED? (edit mode)'}else{'NOT-DELIVERED'}) $rd; Esc }
  }
  L "excel end: $(Home) $(Fg-Text $script:top)"
}
L "end $App idle_ms=$([Cu2N]::IdleMs()) cursor=$([Cu2N]::CursorText()) desktop=$([Cu2N]::InputDesktopName())"
