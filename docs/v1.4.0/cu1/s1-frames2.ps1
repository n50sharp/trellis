param([string]$Log,[string]$SaveDir)
. "$PSScriptRoot\s1-common.ps1"
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
function Wait-NewWindowClass($before,[string]$cls,[int]$timeoutS){
  $dl=(Get-Date).AddSeconds($timeoutS)
  while((Get-Date) -lt $dl){ Start-Sleep -Milliseconds 400; $now=Win-Table; foreach($k in $now.Keys){ if(-not $before.ContainsKey($k) -and $now[$k].cls -eq $cls){ return @{ handle=$k; info=$now[$k] } } } }
  $null
}
function Save-Frame([string]$handle,[string]$path){
  $h=[IntPtr][int64]$handle; $rc=New-Object 'Cu1Native+RECT'; [void][Cu1Native]::GetWindowRect($h,[ref]$rc); $w=$rc.Right-$rc.Left; $hh=$rc.Bottom-$rc.Top
  $bmp=New-Object System.Drawing.Bitmap($w,$hh); $g=[System.Drawing.Graphics]::FromImage($bmp); $dc=$g.GetHdc(); try{ [void][Cu1Native]::PrintWindow($h,$dc,2) } finally { $g.ReleaseHdc($dc); $g.Dispose() }
  $tw=900; $th=[int]($hh*$tw/$w); $o=New-Object System.Drawing.Bitmap($tw,$th); $g2=[System.Drawing.Graphics]::FromImage($o); $g2.DrawImage($bmp,0,0,$tw,$th); $g2.Dispose(); $o.Save($path,[System.Drawing.Imaging.ImageFormat]::Png); $o.Dispose(); $bmp.Dispose()
}
# Google Earth: wait 15 s (not 4) for the globe to draw; also keep one picture for a human look (Earth only; deleted afterwards)
$before=Win-Table; $t0=Get-Date
$p=Start-Process -FilePath 'C:\Program Files\Google\Google Earth Pro\client\googleearth.exe' -PassThru
$w=Wait-NewWindow $before 'Google Earth*' 60
if($w){
  L "Earth: window after $([int]((Get-Date)-$t0).TotalMilliseconds) ms title='$($w.info.name)' pid=$($w.info.pid)"
  Start-Sleep -Seconds 15
  L "Earth (15 s after window): $(Time-Frames $w.handle 20)"
  Save-Frame $w.handle (Join-Path $SaveDir 'earth-frame.png')
  $c=Close-Window $w.handle; Start-Sleep -Seconds 5; L "Earth closed=$c gone=$(-not [Cu1Native]::IsWindow([IntPtr][int64]$w.handle))"
} else { L "Earth: no window" }
# Excel: the main window is class XLMAIN (the first window is the splash)
$before=Win-Table; $t0=Get-Date
$p=Start-Process -FilePath 'C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE' -PassThru
$w=Wait-NewWindowClass $before 'XLMAIN' 60
if($w){
  L "Excel: main window after $([int]((Get-Date)-$t0).TotalMilliseconds) ms title='$($w.info.name)' class=$($w.info.cls) pid=$($w.info.pid)"
  Start-Sleep -Seconds 4
  L "Excel (4 s after window): $(Time-Frames $w.handle 20)"
  $c=Close-Window $w.handle; Start-Sleep -Seconds 5; L "Excel closed=$c gone=$(-not [Cu1Native]::IsWindow([IntPtr][int64]$w.handle))"
  $left=Win-Table; foreach($k in $left.Keys){ if(-not $before.ContainsKey($k) -and $left[$k].pid -eq $w.info.pid){ L "Excel still open after close: class=$($left[$k].cls) title='$($left[$k].name)'" } }
} else { L "Excel: no XLMAIN window" }
L "DONE"
