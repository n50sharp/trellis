param([string]$Log,[int]$ProcId,[switch]$Close)
. "$PSScriptRoot\s1-common.ps1"
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
$t=Win-Table; $mine=@($t.Keys | ? { $t[$_].pid -eq $ProcId })
L "windows of pid ${ProcId}: $($mine.Count)"
foreach($k in $mine){ $r=New-Object 'Cu1Native+RECT'; [void][Cu1Native]::GetWindowRect([IntPtr][int64]$k,[ref]$r); L "  handle=$k class=$($t[$k].cls) title='$($t[$k].name)' rect=$($r.Right-$r.Left)x$($r.Bottom-$r.Top) iconic=$([Cu1Native]::IsIconic([IntPtr][int64]$k))" }
if($Close){ foreach($k in $mine){ $c=Close-Window $k; L "  close $k => $c" }; Start-Sleep -Seconds 6; $left=Win-Table; L "windows left: $(@($left.Keys | ? { $left[$_].pid -eq $ProcId }).Count)" }
L "DONE"
