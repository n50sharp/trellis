$t0=Get-Date
$r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri 'https://inference-api.nousresearch.com/v1/models'
"from Ryzen, no key sent: status $($r.StatusCode) in $([int]((Get-Date)-$t0).TotalMilliseconds) ms, $($r.Content.Length) bytes"
$j=$r.Content | ConvertFrom-Json
"models: $(@($j.data).Count)"
$j.data | ? { $_.id -like 'deepseek/deepseek-v4.1-flash-1214*' } | % { "$($_.id) input=$($_.architecture.input_modalities -join ',')" }
