# T153 (spec 011 design decision 8, scenario 7; PRD E24-S03): Windows permanent proof, runs ELEVATED on the host.
# First half:  .\winperm.ps1 [-Reboot]      -AfterReboot: .\winperm.ps1 -AfterReboot
param([switch]$Reboot, [switch]$AfterReboot,
      [string]$Service = 'TrellisBoot', [string]$Exe = 'C:\Program Files\Trellis\bin\trellisd.exe',
      [string]$BootProc = 'trellis-boot', [int]$WaitSec = 120)
$ErrorActionPreference = 'Continue'
$script:fail = 0
function Verdict($name, $ok, $detail) {
  if ($ok) { $v = 'PASS' } else { $v = 'FAIL'; $script:fail++ }
  Write-Output ("[{0}] {1}: {2}" -f $v, $name, $detail)
}
function WaitRunning($sec) {
  for ($i = 0; $i -lt $sec; $i++) {
    $s = Get-Service $Service -ErrorAction SilentlyContinue
    if ($s -and $s.Status -eq 'Running') { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}
if (-not $AfterReboot) {
  Write-Output "== winperm first half $(Get-Date -Format s) host=$env:COMPUTERNAME"
  # 1 live antivirus on: Defender real-time protection, or (Defender passive because a third-party product owns
  # protection, e.g. Trend Micro / Bitdefender on ryzen) an active Security Center product (productState bit 0x1000)
  $rt = (Get-MpComputerStatus -ErrorAction SilentlyContinue).RealTimeProtectionEnabled
  $av = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction SilentlyContinue |
          Where-Object { ($_.productState -band 0x1000) -ne 0 } | ForEach-Object { $_.displayName } | Select-Object -Unique)
  Verdict 'live antivirus' (($rt -eq $true) -or ($av.Count -gt 0)) "DefenderRealTime=$rt active=$($av -join '; ')"
  # 2 service
  $svc = Get-CimInstance Win32_Service -Filter "Name='$Service'" -ErrorAction SilentlyContinue
  Verdict 'service exists' ($null -ne $svc) "$Service"
  Verdict 'service StartType Automatic' ($svc -and $svc.StartMode -eq 'Auto') "StartMode=$($svc.StartMode)"
  Verdict 'service account LocalSystem' ($svc -and $svc.StartName -eq 'LocalSystem') "StartName=$($svc.StartName)"
  $qf = (sc.exe qfailure $Service | Out-String)
  # "restart without limit": the last configured action repeats forever, so every action line (first, second,
  # subsequent failures) must be RESTART; any NONE/REBOOT/RUN PROCESS means the service gives up or does something else.
  $acts = @([regex]::Matches($qf, '(RESTART|REBOOT|RUN PROCESS|NONE)\s*--') | ForEach-Object { $_.Groups[1].Value })
  $restarts = @($acts | Where-Object { $_ -eq 'RESTART' }).Count
  $rp = [regex]::Match($qf, 'RESET_PERIOD[^:]*:\s*(\S+)').Groups[1].Value
  $noLimit = ($acts.Count -ge 1) -and ($restarts -eq $acts.Count)
  Verdict 'recovery restart without limit' $noLimit "actions=$($acts -join ',') reset_period=$rp"
  # 3 exe path
  # the service binary is trellis-boot.exe in the bin dir (it supervises trellisd.exe, which must sit beside it)
  $bin = Split-Path $Exe
  $bootExe = Join-Path $bin 'trellis-boot.exe'
  $pathOk = $svc -and ($svc.PathName -like "*$bootExe*") -and (Test-Path $Exe)
  Verdict 'exe path' $pathOk "PathName=$($svc.PathName)"
  # 4 Authenticode
  $sig = Get-AuthenticodeSignature $Exe
  Verdict 'Authenticode signature' ($sig.Status -eq 'Valid') "Status=$($sig.Status) Signer=$($sig.SignerCertificate.Subject)"
  # 5 doctor
  # a missing exe must not report the exit code left over from sc.exe above
  if (Test-Path $Exe) {
    $doc = (& $Exe doctor 2>&1 | Out-String)
    Verdict 'trellisd doctor' ($LASTEXITCODE -eq 0) "exit=$LASTEXITCODE"
  } else { Verdict 'trellisd doctor' $false "$Exe not found (Trellis not installed: install.ps1)" }
  # 6 kill trellis-boot, service comes back
  $before = (Get-Process $BootProc -ErrorAction SilentlyContinue | Select-Object -First 1).Id
  Get-Process $BootProc -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
  $back = WaitRunning $WaitSec
  $after = (Get-Process $BootProc -ErrorAction SilentlyContinue | Select-Object -First 1).Id
  Verdict 'kill trellis-boot, service returns' ($back -and $after -and $after -ne $before) "pid $before -> $after"
  if ($Reboot) {
    Verdict 'reboot scheduled' $true 'shutdown /r /t 15; run -AfterReboot once the host is back'
    shutdown.exe /r /t 15 /c "winperm T153 reboot proof"
  }
} else {
  Write-Output "== winperm after reboot $(Get-Date -Format s) host=$env:COMPUTERNAME"
  $up = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
  Verdict 'booted recently' (((Get-Date) - $up).TotalMinutes -lt 30) "LastBootUpTime=$up"
  Verdict 'service started after reboot' (WaitRunning $WaitSec) "$Service Running"
  # no logged-in user: service process is in session 0 and no explorer.exe has an owner
  $bp = Get-Process $BootProc -ErrorAction SilentlyContinue | Select-Object -First 1
  Verdict 'session 0' ($bp -and $bp.SessionId -eq 0) "SessionId=$($bp.SessionId)"
  $expl = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User })
  Verdict 'no logged-in user (no explorer owner)' ($expl.Count -eq 0) "explorer owners=$($expl.Count)"
  # node online in `trellisd node list` is checked on the overlord by scripts/winperm-win.sh (a minion has no fleet registry)
}
Write-Output ($(if ($script:fail -eq 0) { 'PASS' } else { 'FAIL' }) + " ($script:fail failed)")
exit $script:fail
