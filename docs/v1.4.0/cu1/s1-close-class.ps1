param([string]$Log,[string]$Class)
. "$PSScriptRoot\s1-common.ps1"
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
$t=Win-Table
foreach($k in $t.Keys){ if($t[$k].cls -eq $Class){ L "found window class=$Class pid=$($t[$k].pid) title='$($t[$k].name)'"; $c=Close-Window $k; Start-Sleep -Seconds 4; L "closed=$c gone=$(-not [Cu1Native]::IsWindow([IntPtr][int64]$k))" } }
Start-Sleep -Seconds 2
$left=Win-Table; foreach($k in $left.Keys){ if($left[$k].cls -in @($Class,'#32770') -and $left[$k].pid -in @($t.Values | ? { $_.cls -eq $Class } | % { $_.pid })){ L "still open: class=$($left[$k].cls) title='$($left[$k].name)'" } }
L "DONE"
