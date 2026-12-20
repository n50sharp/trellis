# Runs inside the owner's session (one-off /IT task, as in docs/spikes/r75-uia-spike.md). Scratch only; no product file is touched.
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing
if (-not ('Cu1Native' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class Cu1Native {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
}
'@
}
function Top-Windows { $root=[System.Windows.Automation.AutomationElement]::RootElement; $root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition) }
function Win-Table { $h=@{}; foreach($w in (Top-Windows)){ try{ $c=$w.Current; if($c.Name -and $c.NativeWindowHandle){ $h[[string]$c.NativeWindowHandle]=@{ name=$c.Name; pid=$c.ProcessId; cls=$c.ClassName } } }catch{} }; $h }
function Wait-NewWindow($before,[string]$like,[int]$timeoutS){
  $dl=(Get-Date).AddSeconds($timeoutS)
  while((Get-Date) -lt $dl){ Start-Sleep -Milliseconds 400; $now=Win-Table; foreach($k in $now.Keys){ if(-not $before.ContainsKey($k) -and $now[$k].name -like $like){ return @{ handle=$k; info=$now[$k] } } } }
  $null
}
function Close-Window([string]$handle){
  # graceful: UIA WindowPattern.Close (what the X button does); never kills
  foreach($w in (Top-Windows)){ try{ if([string]$w.Current.NativeWindowHandle -eq $handle){ $p=$w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern); $p.Close(); return $true } }catch{} }; $false
}
function Time-Frames([string]$handle,[int]$n){
  $h=[IntPtr][int64]$handle; $rc=New-Object 'Cu1Native+RECT'
  if(-not [Cu1Native]::IsWindow($h)){ return "window gone" }
  [void][Cu1Native]::GetWindowRect($h,[ref]$rc); $w=$rc.Right-$rc.Left; $hh=$rc.Bottom-$rc.Top
  $dpi=[Cu1Native]::GetDpiForWindow($h); $iconic=[Cu1Native]::IsIconic($h)
  $pw=New-Object System.Collections.Generic.List[double]; $full=New-Object System.Collections.Generic.List[double]; $fails=0; $bytes=@(); $distinct=@(); $lum=@()
  $codec=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | ? { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep=New-Object System.Drawing.Imaging.EncoderParameters(1); $ep.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality,[long]70)
  for($i=0;$i -lt $n;$i++){
    $sw=[Diagnostics.Stopwatch]::StartNew()
    $bmp=New-Object System.Drawing.Bitmap($w,$hh,[System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g=[System.Drawing.Graphics]::FromImage($bmp); $dc=$g.GetHdc(); $ok=$false
    try{ $t0=$sw.Elapsed.TotalMilliseconds; $ok=[Cu1Native]::PrintWindow($h,$dc,2); $t1=$sw.Elapsed.TotalMilliseconds } finally { $g.ReleaseHdc($dc); $g.Dispose() }
    $pw.Add($t1-$t0)
    if(-not $ok){ $fails++ }
    # the rest of the helper's Shot(): scale to at most 1280 wide, JPEG quality 70
    $tw=[Math]::Min($w,1280); $th=[int][Math]::Max(1,[Math]::Round($hh*$tw/$w))
    $out=New-Object System.Drawing.Bitmap($tw,$th,[System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g2=[System.Drawing.Graphics]::FromImage($out); $g2.Clear([System.Drawing.Color]::White); $g2.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $g2.DrawImage($bmp,0,0,$tw,$th); $g2.Dispose()
    $ms=New-Object System.IO.MemoryStream; $out.Save($ms,$codec,$ep); $b64=[Convert]::ToBase64String($ms.ToArray()); $sw.Stop()
    $full.Add($sw.Elapsed.TotalMilliseconds); $bytes+=$b64.Length
    if($i -eq 0){ # a coarse "is the picture blank" check on the first frame: 24x16 grid, quantised colours; the pixels are not kept
      $set=@{}; $sum=0.0; $cnt=0
      for($x=0;$x -lt 24;$x++){ for($y=0;$y -lt 16;$y++){ $c=$bmp.GetPixel([int]($x*($w-1)/23),[int]($y*($hh-1)/15)); $set["$([int]($c.R/32)),$([int]($c.G/32)),$([int]($c.B/32))"]=1; $sum+=0.299*$c.R+0.587*$c.G+0.114*$c.B; $cnt++ } }
      $distinct=$set.Count; $lum=[Math]::Round($sum/$cnt,1)
    }
    $ms.Dispose(); $out.Dispose(); $bmp.Dispose()
  }
  function Med($l){ $s=@($l | Sort-Object); if($s.Count%2){ $s[[int](($s.Count-1)/2)] } else { ($s[$s.Count/2-1]+$s[$s.Count/2])/2 } }
  "window ${w}x${hh} dpi=$dpi minimised=$iconic frames=$n printwindow_false=$fails | PrintWindow ms median=$([Math]::Round((Med $pw),1)) worst=$([Math]::Round((($pw|Measure-Object -Maximum).Maximum),1)) best=$([Math]::Round((($pw|Measure-Object -Minimum).Minimum),1)) | full helper Shot (PrintWindow+scale<=1280+JPEG70) ms median=$([Math]::Round((Med $full),1)) worst=$([Math]::Round((($full|Measure-Object -Maximum).Maximum),1)) | jpeg_base64_chars(first)=$($bytes[0]) | first-frame blank check: distinct_colours=$distinct avg_luminance=$lum"
}
