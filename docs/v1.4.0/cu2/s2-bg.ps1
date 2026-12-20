# Put one of OUR windows back behind without activating anything: minimise (no activate) + restore (no activate).
param([string]$Log,[string]$App)
$script:LogPath=$Log; . (Join-Path $PSScriptRoot 's2-common.ps1')
$w=Find-Own $App (St-Load); if(-not $w){ L "no own $App window"; return }; $h=[IntPtr][int64]$w.Current.NativeWindowHandle
L "before: $(Fg-Text $h)"; L "$([Cu2N]::MinimizeRestoreNoActivate($h))"; Start-Sleep -Milliseconds 800; L "after: $(Fg-Text $h) iconic=$([Cu2N]::IsIconic($h)) rect=$([Cu2N]::RectText($h))"
