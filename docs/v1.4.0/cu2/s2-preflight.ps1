# Session 1, read only: quiet-input check (GetLastInputInfo), input desktop (locked / secure?), foreground window class,
# which of the four apps already run (the owner's own windows are never touched). Nothing is clicked or typed.
param([string]$Log)
. (Join-Path $PSScriptRoot 's2-native.ps1')
$o=@()
$o+="time $(Get-Date -Format o)"
$o+="session $([System.Diagnostics.Process]::GetCurrentProcess().SessionId) integrity-limited-task"
$o+="idle_ms $([Cu2N]::IdleMs())"
$o+="input_desktop $([Cu2N]::InputDesktopName())"
$o+="screensaver_running $([Cu2N]::ScreenSaverRunning())"
$fg=[Cu2N]::GetForegroundWindow(); $o+="foreground hwnd=$fg class=$([Cu2N]::ClassOf($fg)) pid=$([Cu2N]::PidOf($fg))"
$o+="cursor $([Cu2N]::CursorText())"
foreach($n in 'notepad','calculatorapp','excel','googleearth','applicationframehost'){ $p=@(Get-Process -Name $n -ErrorAction SilentlyContinue); $o+="proc $n count=$($p.Count) pids=$(($p|%{$_.Id}) -join ',')" }
$o | Set-Content -Path $Log -Encoding UTF8
