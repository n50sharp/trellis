param([string]$Log,[string]$NotepadHandle)
. "$PSScriptRoot\s1-common.ps1"
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
L "session=$((Get-Process -Id $PID).SessionId) user=$env:USERNAME"
# Notepad: the window the product's Open app opened (title not logged: it shows the owner's file name)
L "NOTEPAD (product Open app window, handle $NotepadHandle): $(Time-Frames $NotepadHandle 20)"
$apps=@(
 @{ n='Calculator'; exe='C:\Windows\System32\calc.exe'; like='Calculator'; wait=20 },
 @{ n='Google Earth Pro'; exe='C:\Program Files\Google\Google Earth Pro\client\googleearth.exe'; like='Google Earth*'; wait=60 },
 @{ n='Excel'; exe='C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE'; like='*Excel*'; wait=60 })
foreach($a in $apps){
  $before=Win-Table; $t0=Get-Date
  $p=Start-Process -FilePath $a.exe -PassThru
  $w=Wait-NewWindow $before $a.like $a.wait
  if(-not $w){ L "$($a.n): NO WINDOW in $($a.wait) s (started pid $($p.Id))"; continue }
  L "$($a.n): window after $([int]((Get-Date)-$t0).TotalMilliseconds) ms, title='$($w.info.name)' class=$($w.info.cls) windowpid=$($w.info.pid) startedpid=$($p.Id)"
  Start-Sleep -Seconds 4   # let it paint (Earth draws its globe after the window appears)
  L "$($a.n): $(Time-Frames $w.handle 20)"
  $c=Close-Window $w.handle; Start-Sleep -Seconds 4
  $gone = -not [Cu1Native]::IsWindow([IntPtr][int64]$w.handle)
  L "$($a.n): closed by UIA WindowPattern.Close=$c, window gone=$gone"
  # anything else the app left open that is new (a dialog) is only reported, never touched
  $left=Win-Table; foreach($k in $left.Keys){ if(-not $before.ContainsKey($k) -and $left[$k].pid -eq $w.info.pid){ L "$($a.n): still open after close: '$($left[$k].name)' class=$($left[$k].cls)" } }
}
L "DONE"
