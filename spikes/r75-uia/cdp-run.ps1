param([string]$Only = '-')
$out = 'C:\Users\ngomc\r75-uia\out'; New-Item -ItemType Directory -Force $out | Out-Null
"session: $((Get-Process -Id $PID).SessionId)"
& 'C:\Program Files\nodejs\node.exe' "$PSScriptRoot\cdp-probe.mjs" "$PSScriptRoot\apps.json" $Only $out 2>&1
