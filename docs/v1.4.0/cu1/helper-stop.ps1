# Stops the product's running helper the way aux's cleanup does (unregisterTaskScript in helper.ts): Stop-ScheduledTask; Unregister-ScheduledTask.
param([string]$Tag)
function Np { @(Get-Process notepad -ErrorAction SilentlyContinue | % { "$($_.Id)" }) -join ',' }
$task=@(Get-ScheduledTask | ? { $_.TaskName -like 'trellis-uia-*' -and $_.State -eq 'Running' })
"[$Tag] $(Get-Date -Format 'HH:mm:ss.fff') running helper tasks: $(($task | % TaskName) -join ',')"
$hp=@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ? { $_.CommandLine -match 'uia-helper' } | % { $_.ProcessId })
"[$Tag] helper pids before: $($hp -join ',')  notepad pids before: $(Np)"
foreach($t in $task){ Stop-ScheduledTask -TaskName $t.TaskName -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $t.TaskName -Confirm:$false -ErrorAction SilentlyContinue }
foreach($s in 2,10){ Start-Sleep -Seconds $(if($s -eq 2){2}else{8})
  $alive=@($hp | ? { Get-Process -Id $_ -ErrorAction SilentlyContinue })
  "[$Tag] $(Get-Date -Format 'HH:mm:ss.fff') +${s}s helper pids alive: $($alive -join ',')  notepad pids alive: $(Np)" }
"[$Tag] trellis-uia tasks now: $((Get-ScheduledTask | ? TaskName -like 'trellis-uia-*' | % { $_.TaskName + '=' + $_.State }) -join ',')"
