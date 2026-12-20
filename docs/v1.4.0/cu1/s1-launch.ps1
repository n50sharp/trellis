# Session-1 side of the survival test: start one app the way the helper does (LaunchApp in uia-helper.ps1), report its pids, optionally hold, then exit.
param([string]$Log,[ValidateSet('path','explorer')][string]$Route,[string]$Target,[string]$Like='',[string]$Class='',[string]$ProcNames,[int]$WaitS=60,[int]$Hold=0)
. "$PSScriptRoot\s1-common.ps1"
function L($s){ ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'),$s) | Add-Content -Path $Log }
$names=$ProcNames -split ','
$preIds=@(Get-Process -ErrorAction SilentlyContinue | ? { $names -contains $_.ProcessName } | % { $_.Id })
$before=Win-Table; $t0=Get-Date
if($Route -eq 'path'){ $p=Start-Process -FilePath $Target -PassThru; L "started by Start-Process pid=$($p.Id), my parent is this task's powershell pid=$PID" }
else { & (Join-Path $env:SystemRoot 'explorer.exe') ("shell:AppsFolder\" + $Target); L "started by explorer.exe shell:AppsFolder (not a child of this task)" }
$dl=(Get-Date).AddSeconds($WaitS); $win=$null
while((Get-Date) -lt $dl -and -not $win){ Start-Sleep -Milliseconds 400; $now=Win-Table
  foreach($k in $now.Keys){ if($before.ContainsKey($k)){continue}; $i=$now[$k]; if(($Like -and $i.name -like $Like) -or ($Class -and $i.cls -eq $Class)){ $win=@{handle=$k;info=$i}; break } } }
if(-not $win){ L "NO WINDOW after $WaitS s"; L "DONE"; exit }
$newIds=@(Get-Process -ErrorAction SilentlyContinue | ? { $names -contains $_.ProcessName -and $preIds -notcontains $_.Id } | % { $_.Id })
L "READY window after $([int]((Get-Date)-$t0).TotalMilliseconds) ms class=$($win.info.cls) windowpid=$($win.info.pid) handle=$($win.handle) NEWPIDS=$($newIds -join ',')"
if($Hold -gt 0){ Start-Sleep -Seconds $Hold }
L "DONE"
