# Read only: which of our windows are open, foreground, Excel object-model read, Calculator suspension.
param([string]$Log)
$script:LogPath=$Log; . (Join-Path $PSScriptRoot 's2-common.ps1')
$st=St-Load; L "idle_ms=$([Cu2N]::IdleMs()) desktop=$([Cu2N]::InputDesktopName()) cursor=$([Cu2N]::CursorText()) fg=$([Cu2N]::ClassOf([Cu2N]::GetForegroundWindow()))"
foreach($a in 'notepad','calc','earth','excel'){ $w=Find-Own $a $st; if($w){ $h=[IntPtr][int64]$w.Current.NativeWindowHandle; L "$a own window hwnd=$h pid=$($w.Current.ProcessId) rect=$([Cu2N]::RectText($h)) iconic=$([Cu2N]::IsIconic($h))" } else { L "$a own window: none" } }
$w=Find-Own 'excel' $st; if($w){ $g=Xl-Grid ([IntPtr][int64]$w.Current.NativeWindowHandle); L "excel read: $(Xl-Read $g)"; L "excel top-level windows: $([Cu2N]::TopOfPid([uint32]$w.Current.ProcessId))" }
foreach($p in @(Get-Process excel,CalculatorApp -ErrorAction SilentlyContinue)){ L "$($p.ProcessName) pid=$($p.Id) top-level: $([Cu2N]::TopOfPid([uint32]$p.Id))" }
