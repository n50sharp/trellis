# Host load sampler for scripts/ryzen-test.sh (v1.2.0 T7, R209). Runs on Ryzen (Windows) itself: one loop, one sample
# per second, no ssh per sample. Same sampler that measured the 12 Dec 2026 full run (research/v1.2/04-testing.md).
# Writes  HH:mm:ss cpu=<host CPU %, all cores> freemb=<free physical MB> trellisdMB=<MB>  to sampler-<Id>.txt.
# The runner starts it once per run and stops it by creating sampler-<Id>.stop; MaxSeconds is the safety net so a
# runner that dies can never leave a sampler running.
param(
  [Parameter(Mandatory = $true)][string]$Id,
  [string]$Dir = 'D:\kheira-ci',
  [int]$MaxSeconds = 1800
)
$ErrorActionPreference = 'SilentlyContinue'
$out = Join-Path $Dir "sampler-$Id.txt"
$stop = Join-Path $Dir "sampler-$Id.stop"
$end = (Get-Date).AddSeconds($MaxSeconds)
Remove-Item $stop -ErrorAction SilentlyContinue
"# start " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | Out-File -FilePath $out -Encoding utf8
while ((Get-Date) -lt $end -and -not (Test-Path $stop)) {
  $os = Get-CimInstance Win32_OperatingSystem
  $c = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  $t = Get-Process trellisd -ErrorAction SilentlyContinue
  '{0} cpu={1} freemb={2} trellisdMB={3}' -f (Get-Date -Format 'HH:mm:ss'), $c, [math]::Round($os.FreePhysicalMemory / 1024), [math]::Round($t.PrivateMemorySize64 / 1MB) | Out-File -FilePath $out -Append -Encoding utf8
  Start-Sleep -Seconds 1
}
"# end " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | Out-File -FilePath $out -Append -Encoding utf8
Remove-Item $stop -ErrorAction SilentlyContinue
