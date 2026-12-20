# Discovery (no input sent): launch our own window, list its child HWNDs and a redacted UIA tree, list other top-level
# windows of the same process (dialogs). The window is left open for the spike run (closed by s2-close.ps1).
param([string]$Log,[string]$App)
$script:LogPath=$Log; . (Join-Path $PSScriptRoot 's2-common.ps1')
L "discover $App idle_ms=$([Cu2N]::IdleMs()) desktop=$([Cu2N]::InputDesktopName()) cursor=$([Cu2N]::CursorText())"
$before=Win-Table
$w=Find-Own $App (St-Load); if(-not $w){ $w=Launch $App } else { L "already open (mine)" }
if(-not $w){ return }
Start-Sleep -Seconds 4
$top=[IntPtr][int64]$w.Current.NativeWindowHandle
L "top hwnd=$top cls=$($w.Current.ClassName) rect=$([Cu2N]::RectText($top)) iconic=$([Cu2N]::IsIconic($top)) $(Fg-Text $top) preexisting=$($before.ContainsKey([string]$top))"
L "children: $([Cu2N]::Children($top))"
$pid0=$w.Current.ProcessId
$now=Win-Table; foreach($k in $now.Keys){ if(-not $before.ContainsKey($k)){ $n=$now[$k]; $nm= if($n.name -match 'cu2|Google Earth|Calculator|Excel|Tips|Notepad'){$n.name}else{'<hidden>'}; L "new top-level since start: hwnd=$k cls=$($n.cls) pid=$($n.pid) name='$nm'" } }
L "--- UIA tree (control view, redacted)"
Dump-Tree $w 9 400 | % { L $_ }
L "cursor after=$([Cu2N]::CursorText()) idle_ms=$([Cu2N]::IdleMs())"
