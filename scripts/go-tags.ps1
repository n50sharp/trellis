# PowerShell twin of scripts/go-tags.sh (T073). It reads DEFAULT_TAGS from go-tags.sh so the tag list has
# one source of truth.
#
# Usage: $tags = & "$PSScriptRoot\go-tags.ps1" e2e privileged
#   returns the default tags plus any extra tags as one comma-separated string for `go ... -tags $tags`.
$ErrorActionPreference = 'Stop'

$shPath = Join-Path $PSScriptRoot 'go-tags.sh'
$line = Select-String -Path $shPath -Pattern '^DEFAULT_TAGS="([^"]*)"' | Select-Object -First 1
if (-not $line) { throw "DEFAULT_TAGS not found in $shPath" }
$default = $line.Matches[0].Groups[1].Value

$tags = New-Object System.Collections.Generic.List[string]
foreach ($t in @($default) + $args) {
  foreach ($u in ("$t" -split '[,\s]+')) {
    if ($u -ne '' -and -not $tags.Contains($u)) { $tags.Add($u) }
  }
}
Write-Output ($tags -join ',')
