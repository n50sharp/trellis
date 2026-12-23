# Kheira on Windows: set up the agent part on a new machine (needed once; the installer does not do it).
# Run in an Administrator PowerShell WITHIN 10 MINUTES after install.ps1: Kheira withdraws the agent bundle when nothing runs it
# for 10 minutes, and then refuses the same bundle again.
#   powershell -NoProfile -ExecutionPolicy Bypass -File windows-agent-part.ps1 -Agent overlord  -User <your Windows user name>
#   powershell -NoProfile -ExecutionPolicy Bypass -File windows-agent-part.ps1 -Agent missioner -User <your Windows user name>
# overlord = the main machine, missioner = every other machine. -User is who sits at the screen: desktop control runs there.
param(
    [Parameter(Mandatory = $true)][ValidateSet('overlord', 'missioner')][string]$Agent,
    [Parameter(Mandatory = $true)][string]$User
)
$ErrorActionPreference = 'Stop'
$Bin = 'C:\Program Files\Trellis\bin'
$DD = 'C:\ProgramData\Trellis'
$Core = "$DD\core"
$Conf = "$DD\auxconf"
$Log = "$DD\logs\trellis-aux.log"
$Utf8 = New-Object System.Text.UTF8Encoding $false
# "aux" is a reserved name in Windows: files under the aux folder need the \\?\ form.
$Slots = '\\?\C:\ProgramData\Trellis\aux'

$state = [System.IO.File]::ReadAllText("$Slots\state.json") | ConvertFrom-Json
if ($state.current -notin 'a', 'b') { throw 'no agent bundle is staged on this machine' }

if (Get-ScheduledTask -TaskName TrellisAux -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName TrellisAux }
Stop-Service TrellisBoot -Force

# 1. The Node program that comes inside the bundle.
[System.IO.File]::Copy("$Slots\$($state.current)\node.exe", "$Bin\node.exe", $true)

# 2. The agent's own account and its settings file (Welcome fills in the model you choose).
foreach ($d in "$Conf\agents", "$DD\auxstate", "$DD\logs", "$DD\uiatmp") { [void][System.IO.Directory]::CreateDirectory($d) }
$have = & "$Bin\trellisd.exe" ctl agent list --state-dir $Core --ledger "$Core\ledger.db" | Out-String
if ($have -notmatch "\b$Agent\b") {
    & "$Bin\trellisd.exe" ctl agent create --state-dir $Core --ledger "$Core\ledger.db" $Agent
    if ($LASTEXITCODE -ne 0) { throw "could not create the agent account $Agent" }
}
if ($Agent -eq 'overlord') { $role = 'planner'; $persona = "You are the Kheira overlord, the planner for the owner's machines." }
else { $role = 'tester'; $persona = "You are a Kheira minion agent. You do the owner's missions on this machine." }
$file = "$Conf\agents\$Agent.toml"
if (-not (Test-Path -LiteralPath $file)) {
    [System.IO.File]::WriteAllText($file, @"
persona = "$persona"
role = "$role"
model = "deepseek/deepseek-v4-flash-0731"
toolsets = ["files", "web", "memory", "history", "escalation", "pane", "skills"]
"@, $Utf8)
}
# The backup looks for the agent settings and learned skills in these two folders.
[Environment]::SetEnvironmentVariable('TRELLIS_AUX_CONFIG', $Conf, 'Machine')
[Environment]::SetEnvironmentVariable('TRELLIS_AUX_STATE', "$DD\auxstate", 'Machine')

# 3. A task that always runs the active bundle, from the moment Windows starts.
& icacls.exe "$DD\uiatmp" /grant "${User}:(OI)(CI)M" | Out-Null
[System.IO.File]::WriteAllText("$DD\aux-slot.mjs", @'
import fs from 'node:fs';
const s = JSON.parse(fs.readFileSync('\\\\?\\C:\\ProgramData\\Trellis\\aux\\state.json', 'utf8'));
console.log('set SLOT=' + s.current);
'@, $Utf8)
$cmd = @"
@echo off
:loop
set TRELLIS_UIA_USER=$User
set TEMP=$DD\uiatmp
set TMP=$DD\uiatmp
"$Bin\node.exe" "$DD\aux-slot.mjs" > "$DD\aux-slot.cmd"
call "$DD\aux-slot.cmd"
"$Bin\node.exe" "$DD\aux\%SLOT%\node_modules\@trellis\aux-node\src\main.js" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config "$Conf" --aux-state "$DD\auxstate" --interval-ms 1000 >> "$Log" 2>&1
ping -n 4 127.0.0.1 >nul
goto loop
"@
[System.IO.File]::WriteAllText("$DD\aux-run.cmd", $cmd.Replace("`r`n", "`n").Replace("`n", "`r`n"), $Utf8)
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$DD\aux-run.cmd`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName TrellisAux -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Kheira agent part' -Force | Out-Null

Start-Service TrellisBoot
$before = if (Test-Path -LiteralPath $Log) { (Get-Item -LiteralPath $Log).Length } else { 0 }
Start-ScheduledTask -TaskName TrellisAux
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 2
    if ((Test-Path -LiteralPath $Log) -and (Get-Item -LiteralPath $Log).Length -gt $before -and (Select-String -LiteralPath $Log -Pattern 'aux-node ready' -Quiet)) {
        Write-Host "Kheira agent part is running ($Agent)"
        exit 0
    }
}
Write-Host "not ready after 2 minutes, see $Log"
exit 1
