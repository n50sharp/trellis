# Calculator: snapshot, record events (programmatic Invoke + one physical click + keystrokes), replay one op. Session 1.
param([string]$Out = 'C:\Users\ngomc\r75-uia\out')
. "$PSScriptRoot\uia-lib.ps1"
New-Item -ItemType Directory -Force $Out | Out-Null
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace W -Name N -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool GetCursorPos(out System.Drawing.Point p); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,System.UIntPtr e);' -ReferencedAssemblies System.Drawing
$win = $null
try {
"session: $((Get-Process -Id $PID).SessionId)"
$beforeH = @(Get-TopWindows | ? { $_.Current.Name -eq 'Calculator' } | % { $_.Current.NativeWindowHandle })
Start-Process calc.exe
$win = Wait-Window { Find-Window -NameLike 'Calculator' -ExcludeHandles $beforeH } 20
if (-not $win) { 'FAIL: no Calculator window'; return }
"window: name='$($win.Current.Name)' cls=$($win.Current.ClassName) hwnd=$($win.Current.NativeWindowHandle) pid=$($win.Current.ProcessId) (frame host, not the app process)"
Start-Sleep 2
$sw = [Diagnostics.Stopwatch]::StartNew()
$snap = Get-UiaSnapshot $win 12 500
"snapshot: $($snap.Count) nodes in $($sw.ElapsedMilliseconds) ms"
$snap | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Out 'calc-tree.json')
$snap | ? { $_.id -match 'num[0-9]Button|plus|equal|clear|CalculatorResults|Header|Nav' -or $_.type -eq 'Window' } | Select -First 16 | % { "  $($_.ref) d$($_.depth) $($_.type) name='$($_.name)' id='$($_.id)' cls=$($_.cls) patterns=$($_.patterns)" }

$rec = New-Object UiaRecorder; $rec.Start($win)
# a) programmatic: 2 + 3 =
foreach ($id in 'clearButton','num2Button','plusButton','num3Button','equalButton') { (Find-Step $win @{ id = $id }).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 500 }
Start-Sleep -Milliseconds 400
"programmatic 2+3 -> '$((Find-Step $win @{ id = 'CalculatorResults' }).Current.Name)'"
# b) one physical mouse click on '7' (what the owner's click looks like to UIA). Cursor is put back afterwards.
$b7 = Find-Step $win @{ id = 'num7Button' }; $r7 = $b7.Current.BoundingRectangle; $pt = [pscustomobject]@{ X = $r7.X + $r7.Width / 2; Y = $r7.Y + $r7.Height / 2 }   # GetClickablePoint threw 'no clickable point' on this XAML button
$old = New-Object System.Drawing.Point; [W.N]::GetCursorPos([ref]$old) | Out-Null
[W.N]::SetCursorPos([int]$pt.X, [int]$pt.Y) | Out-Null; Start-Sleep -Milliseconds 150
[W.N]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [W.N]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 400
[W.N]::SetCursorPos($old.X, $old.Y) | Out-Null
"physical click on 7 -> '$((Find-Step $win @{ id = 'CalculatorResults' }).Current.Name)'"
# c) keyboard: foreground the window and type
(Find-Step $win @{ id = 'num5Button' }).SetFocus(); Start-Sleep -Milliseconds 300; [System.Windows.Forms.SendKeys]::SendWait('{ESC}1{+}1{ENTER}')   # the frame window itself refuses SetFocus; a button in it works; Start-Sleep -Milliseconds 500
"keyboard 1+1 -> '$((Find-Step $win @{ id = 'CalculatorResults' }).Current.Name)'"
$events = Dump-Recorder $rec; $rec.Stop()
$events | Set-Content (Join-Path $Out 'calc-events.txt')
"recorded events: $($events.Count)"
"event counts by kind: " + (($events | % { $p = $_ -split "`t"; if ($p[1] -like 'prop:*') { $p[1] + ':' + ($p[2] -split '\|')[0] } else { $p[1] } } | Group-Object | % { "$($_.Name)=$($_.Count)" }) -join ' ')
$events | ? { $_ -match '\tinvoke\t|\tselected\t' } | Select -First 12 | % { "  $_" }

# replay op as data, with new args
$op = Get-Content "$PSScriptRoot\ops\calc.add.json" -Raw | ConvertFrom-Json
$sw.Restart(); $res = Invoke-UiaOp $win $op @{ a = 7; b = 8 }
"replay calc.add(7,8) -> '$res' in $($sw.ElapsedMilliseconds) ms; verdict: " + $(if ($res -match 'Display is 15') { 'PASS' } else { 'FAIL' })
$sw.Restart(); $res = Invoke-UiaOp $win $op @{ a = 120; b = 305 }
"replay calc.add(120,305) -> '$res' in $($sw.ElapsedMilliseconds) ms; verdict: " + $(if ($res -match 'Display is 425') { 'PASS' } else { 'FAIL' })
} catch { "ERROR: $_`n$($_.ScriptStackTrace)" } finally {
  if ($win) { Close-Window $win; Start-Sleep 1; "window closed gracefully: " + (-not (Get-TopWindows | ? { $_.Current.NativeWindowHandle -eq $win.Current.NativeWindowHandle })) }
}
