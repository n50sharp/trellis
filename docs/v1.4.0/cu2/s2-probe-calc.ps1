# Read only: where is Calculator's CoreWindow when the frame is in the background?
param([string]$Log)
$script:LogPath=$Log; . (Join-Path $PSScriptRoot 's2-common.ps1')
$st=St-Load; $w=Find-Own 'calc' $st; $top=[IntPtr][int64]$w.Current.NativeWindowHandle
foreach($p in @(Get-Process CalculatorApp,ApplicationFrameHost -ErrorAction SilentlyContinue)){ L "proc $($p.ProcessName) pid=$($p.Id) responding=$($p.Responding) top-level: $([Cu2N]::TopOfPid([uint32]$p.Id))" }
L "frame children: $([Cu2N]::Children($top)) $(Fg-Text $top)"
$cw=$UA::RootElement.FindFirst($TS::Children,[System.Windows.Automation.PropertyCondition]::new($UA::ClassNameProperty,'Windows.UI.Core.CoreWindow'))
L "uia root child CoreWindow: $(if($cw){"hwnd=$($cw.Current.NativeWindowHandle) pid=$($cw.Current.ProcessId) name='$($cw.Current.Name)'"}else{'none'})"
$res=By-Id $w 'CalculatorResults'; L "CalculatorResults under frame: $(if($res){$res.Current.Name}else{'not found'})"
foreach($p in @(Get-Process CalculatorApp -ErrorAction SilentlyContinue)){
  $th=@($p.Threads); $sus=@($th | ? { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count
  L "CalculatorApp threads=$($th.Count) suspended_threads=$sus"
  foreach($part in ([Cu2N]::TopOfPid([uint32]$p.Id) -split ' \| ')){ $f=$part -split ':'; if($f[1] -eq 'Windows.UI.Core.CoreWindow'){
    $ce=El-FromHandle $f[0]; L "FromHandle(CoreWindow $($f[0])): $(if($ce){"name='$($ce.Current.Name)' parent=$([Cu2N]::ParentOf([IntPtr][int64]$f[0]))"}else{'null'})"
    if($ce){ $r=By-Id $ce 'CalculatorResults'; L "CalculatorResults via CoreWindow: $(if($r){$r.Current.Name}else{'not found'})"; $b=By-Id $ce 'num7Button'; L "num7Button via CoreWindow: $(if($b){'found rect='+$b.Current.BoundingRectangle}else{'not found'})" } } }
}
