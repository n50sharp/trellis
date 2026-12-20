param([string]$Log,[string]$SaveDir)
. "$PSScriptRoot\s1-common.ps1"
if (-not ('Cu1Fg' -as [type])) { Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Cu1Fg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }' }
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
function Stats($bmp,[int]$x0,[int]$y0,[int]$x1,[int]$y1){ $set=@{}; $sum=0.0; $n=0
  for($i=0;$i -lt 30;$i++){ for($j=0;$j -lt 20;$j++){ $c=$bmp.GetPixel([int]($x0+($x1-$x0)*$i/29),[int]($y0+($y1-$y0)*$j/19)); $set["$([int]($c.R/32)),$([int]($c.G/32)),$([int]($c.B/32))"]=1; $sum+=0.299*$c.R+0.587*$c.G+0.114*$c.B; $n++ } }
  "distinct_colours=$($set.Count) avg_luminance=$([Math]::Round($sum/$n,1))" }
$before=Win-Table
$p=Start-Process -FilePath 'C:\Program Files\Google\Google Earth Pro\client\googleearth.exe' -PassThru
$earth=Wait-NewWindow $before 'Google Earth*' 60
if(-not $earth){ L "Earth: no window"; L "DONE"; exit }
Start-Sleep -Seconds 20
$hwnd=[IntPtr][int64]$earth.handle; $rc=New-Object 'Cu1Native+RECT'; [void][Cu1Native]::GetWindowRect($hwnd,[ref]$rc); $winW=$rc.Right-$rc.Left; $winH=$rc.Bottom-$rc.Top
L "Earth window ${winW}x${winH} at ($($rc.Left),$($rc.Top)); foreground-is-earth=$([Cu1Fg]::GetForegroundWindow() -eq $hwnd)"
$gx0=[int]($winW*0.35); $gx1=[int]($winW*0.95); $gy0=[int]($winH*0.1); $gy1=[int]($winH*0.9)   # the globe area (right of the side panel)
foreach($flag in 0,1,2){
  $bmp=New-Object System.Drawing.Bitmap($winW,$winH); $g=[System.Drawing.Graphics]::FromImage($bmp); $dc=$g.GetHdc(); $ok=$false; try{ $ok=[Cu1Native]::PrintWindow($hwnd,$dc,[uint32]$flag) } finally { $g.ReleaseHdc($dc); $g.Dispose() }
  L "PrintWindow flags=$flag returned $ok; globe area: $(Stats $bmp $gx0 $gy0 $gx1 $gy1)"; $bmp.Dispose()
}
if([Cu1Fg]::GetForegroundWindow() -eq $hwnd){
  # only the Earth window's own rectangle, only because Earth is the foreground window (nothing of the owner's is on top of it); in memory + one scaled picture of the globe for a human look
  $bmp=New-Object System.Drawing.Bitmap($winW,$winH); $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($rc.Left,$rc.Top,0,0,(New-Object System.Drawing.Size($winW,$winH))); $g.Dispose()
  L "CopyFromScreen of the Earth rect: globe area: $(Stats $bmp $gx0 $gy0 $gx1 $gy1)"
  $crop=$bmp.Clone((New-Object System.Drawing.Rectangle($gx0,$gy0,($gx1-$gx0),($gy1-$gy0))),$bmp.PixelFormat); $tw=700; $th=[int]($crop.Height*$tw/$crop.Width); $o=New-Object System.Drawing.Bitmap($tw,$th); $g2=[System.Drawing.Graphics]::FromImage($o); $g2.DrawImage($crop,0,0,$tw,$th); $g2.Dispose(); $o.Save((Join-Path $SaveDir 'earth-screen-globe.png'),[System.Drawing.Imaging.ImageFormat]::Png); $o.Dispose(); $crop.Dispose(); $bmp.Dispose()
} else { L "Earth is not the foreground window: screen copy skipped (it could include other windows)" }
$c=Close-Window $earth.handle; Start-Sleep -Seconds 5; L "Earth closed=$c gone=$(-not [Cu1Native]::IsWindow($hwnd))"
L "DONE"
