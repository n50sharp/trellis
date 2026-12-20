# Read-only: GET the Nous model list with the key already on this machine. The key is never printed or written.
$ErrorActionPreference='Stop'
$k=(Get-Content 'C:\ProgramData\Trellis\secrets\nous.key' -Raw).Trim()
"key file: $($k.Length) chars (value not shown)"
$t0=Get-Date
try {
  $r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri 'https://inference-api.nousresearch.com/v1/models' -Headers @{Authorization="Bearer $k"}
  "status $($r.StatusCode) in $([int]((Get-Date)-$t0).TotalMilliseconds) ms, $($r.Content.Length) bytes"
  $j=$r.Content | ConvertFrom-Json
  $ids=@($j.data | % { $_.id })
  "models listed: $($ids.Count)"
  $ids | Sort-Object | % { $_ }
  "--- full record for any deepseek 1214 id (no secrets in a model record)"
  $j.data | ? { $_.id -like '*1214*' } | ConvertTo-Json -Depth 6
} catch { "ERROR: " + $_.Exception.Message.Replace($k,'***') }
