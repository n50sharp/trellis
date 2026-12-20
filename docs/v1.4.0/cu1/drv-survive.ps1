param([int]$Runs=3,[string]$Cases='calc,earth-path,excel-path,earth-explorer,excel-explorer',[string]$Variant='natural')
. C:\Users\<owner-user>\cu1-scratch\s1-run.ps1
$sc='C:\Users\<owner-user>\cu1-scratch'
$defs=@{
 'calc'=@{ route='path'; target='C:\Windows\System32\calc.exe'; like='Calculator'; cls=''; procs='CalculatorApp,Calculator,calc'; wait=25; closeTitle='Calculator'; closeClass='ApplicationFrameWindow' }
 'earth-path'=@{ route='path'; target='C:\Program Files\Google\Google Earth Pro\client\googleearth.exe'; like='Google Earth*'; cls=''; procs='googleearth'; wait=60 }
 'excel-path'=@{ route='path'; target='C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE'; like=''; cls='XLMAIN'; procs='EXCEL'; wait=60 }
 'earth-explorer'=@{ route='explorer'; target='{6D809377-6AF0-444B-8957-A3773F02200E}\Google\Google Earth Pro\client\googleearth.exe'; like='Google Earth*'; cls=''; procs='googleearth'; wait=60 }
 'excel-explorer'=@{ route='explorer'; target='Microsoft.Office.EXCEL.EXE.15'; like=''; cls='XLMAIN'; procs='EXCEL'; wait=60 }
}
function RunS1([string]$Script,[string]$ScriptArgs,[string]$LogName,[int]$TimeoutS,[switch]$StopWhileRunning,[string]$ReadyMarker){
  $log="$sc\$LogName"; Remove-Item $log -ErrorAction SilentlyContinue
  $name="cu1-s-$([guid]::NewGuid().ToString('N').Substring(0,6))"
  try { Start-Session1Task "$sc\$Script" "-Log `"$log`" $ScriptArgs" $name
    if($StopWhileRunning){ $dl=(Get-Date).AddSeconds($TimeoutS); while((Get-Date) -lt $dl){ Start-Sleep -Milliseconds 500; if((Test-Path $log) -and (Select-String -Path $log -Pattern $ReadyMarker -Quiet)){ break } }; Start-Sleep -Seconds 2; Remove-Task $name }
    else { [void](Wait-TaskEnd $name $TimeoutS) }
  } finally { Remove-Task $name }
  if(Test-Path $log){ Get-Content $log } else { @('no log') }
}
foreach($case in ($Cases -split ',')){
  $d=$defs[$case]
  for($r=1;$r -le $Runs;$r++){
    $tag="$case run$r $Variant"
    $argStr="-Route $($d.route) -Target `"$($d.target)`" -Like `"$($d.like)`" -Class `"$($d.cls)`" -ProcNames $($d.procs) -WaitS $($d.wait) -Hold $(if($Variant -eq 'stopped'){120}else{0})"
    $lines=RunS1 's1-launch.ps1' $argStr "launch-$case.log" 150 -StopWhileRunning:($Variant -eq 'stopped') -ReadyMarker 'READY|NO WINDOW'
    $lines | % { "[$tag] $_" }
    $ready=$lines | ? { $_ -match 'READY' } | Select-Object -First 1
    if(-not $ready){ "[$tag] no window, skipping survival check"; continue }
    $pids=@(); if($ready -match 'NEWPIDS=([\d,]*)'){ $pids=@($Matches[1] -split ',' | ? { $_ } | % { [int]$_ }) }
    $t0=Get-Date
    foreach($s in 3,10){ $w=[Math]::Max(0,$s-([int]((Get-Date)-$t0).TotalSeconds)); Start-Sleep -Seconds $w
      $alive=@($pids | ? { Get-Process -Id $_ -ErrorAction SilentlyContinue })
      "[$tag] +${s}s after the task ended/was stopped: app pids $($pids -join ',') alive=[$($alive -join ',')] ($($alive.Count) of $($pids.Count))" }
    # close what we opened, gracefully, one pid at a time, in the owner's session
    if($d.closeTitle){ $cl=RunS1 's1-close-title.ps1' "-Title $($d.closeTitle) -Class $($d.closeClass)" "close-$case.log" 60; $cl | % { "[$tag] close: $_" } }
    else { foreach($pid2 in $pids){ if(Get-Process -Id $pid2 -ErrorAction SilentlyContinue){ $cl=RunS1 's1-close-pid.ps1' "-ProcId $pid2 -Close" "close-$case.log" 60; $cl | % { "[$tag] close: $_" } } } }
    Start-Sleep -Seconds 3
    $still=@($pids | ? { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    "[$tag] after graceful close, still running: [$($still -join ',')]"
  }
}
"leftover cu1 tasks: $(@(Get-ScheduledTask | ? TaskName -like 'cu1-*').Count)"
