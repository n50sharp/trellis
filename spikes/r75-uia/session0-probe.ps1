# What does UIA see from the ssh shell? (expected: session 0 desktop, no user windows)
. "$PSScriptRoot\uia-lib.ps1"
"session id: $((Get-Process -Id $PID).SessionId)  user: $env:USERNAME  integrity: $(((whoami /groups | Select-String 'Mandatory Label').ToString() -split '\s{2,}')[0].Trim())"
$w = @(Get-TopWindows)
"top-level windows visible: $($w.Count)"
$w | % { "  $($_.Current.ControlType.ProgrammaticName) '$($_.Current.Name)' cls=$($_.Current.ClassName) pid=$($_.Current.ProcessId)" } | Select -First 10
$np = Get-Process notepad,CalculatorApp -ErrorAction SilentlyContinue
"notepad/calc procs (any session): " + (($np | % { "$($_.Name)#$($_.Id)/s$($_.SessionId)" }) -join ' ')
