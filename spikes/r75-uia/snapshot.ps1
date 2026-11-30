# Read-only: snapshot the first top-level window whose name matches -NameLike (tab / list item names redacted).
param([string]$NameLike = '*Notepad*', [string]$Out = 'C:\Users\ngomc\r75-uia\out', [int]$MaxNodes = 300)
. "$PSScriptRoot\uia-lib.ps1"
New-Item -ItemType Directory -Force $Out | Out-Null
$w = Find-Window -NameLike $NameLike
if (-not $w) { 'no window'; return }
$snap = Get-UiaSnapshot $w 12 $MaxNodes -Redact
$tag = ($NameLike -replace '[^A-Za-z]','')
$snap | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Out "snapshot-$tag.json")
$snap | ? { $_.type -notmatch 'Text|Group|Pane' -or $_.patterns } | % { "$($_.ref) d$($_.depth) $($_.type) name='$($_.name)' id='$($_.id)' cls=$($_.cls) patterns=$($_.patterns)" } | Set-Content (Join-Path $Out "snapshot-$tag.txt")
"nodes: $($snap.Count)"
