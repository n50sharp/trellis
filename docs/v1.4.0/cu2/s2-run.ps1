# Admin side (ssh, session 0): one-off /IT task for the signed-in user (R75 method, docs/spikes/r75-uia-spike.md section 2),
# copied from docs/v1.4.0/cu1/s1-run.ps1. Always unregisters the task.
function Start-Session1Task([string]$Script,[string]$ScriptArgs,[string]$Name){
  $arg="-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`" $ScriptArgs"
  $action=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
  $principal=New-ScheduledTaskPrincipal -UserId $env:CU2_USER -LogonType Interactive -RunLevel Limited
  $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $Name -Action $action -Principal $principal -Settings $settings | Out-Null
  Start-ScheduledTask -TaskName $Name
}
function Wait-TaskEnd([string]$Name,[int]$TimeoutS){
  $dl=(Get-Date).AddSeconds($TimeoutS)
  while((Get-Date) -lt $dl){ Start-Sleep -Milliseconds 500; if((Get-ScheduledTask -TaskName $Name).State -ne 'Running'){ return $true } }
  $false
}
function Remove-Task([string]$Name){ Stop-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $Name -Confirm:$false -ErrorAction SilentlyContinue }
