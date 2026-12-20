param([string]$Log,[string]$Title,[string]$Class)
. "$PSScriptRoot\s1-common.ps1"
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
$t=Win-Table
foreach($k in $t.Keys){ if($t[$k].name -eq $Title -and $t[$k].cls -eq $Class){ $c=Close-Window $k; Start-Sleep -Seconds 3; L "closed '$Title' ($Class) => $c, gone=$(-not [Cu1Native]::IsWindow([IntPtr][int64]$k))" } }
L "DONE"
