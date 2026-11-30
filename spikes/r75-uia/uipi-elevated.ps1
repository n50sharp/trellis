# Runs at High integrity (task RunLevel Highest): opens an elevated regedit (read-only use: we never touch a key) for 40 s, then closes it.
. "$PSScriptRoot\uia-lib.ps1"
"elevated side: $((whoami /groups | Select-String 'Mandatory Label').ToString() -split '\s{2,}' | select -First 1)"
$p = Start-Process regedit.exe -PassThru
$w = Wait-Window { Find-Window -NameLike 'Registry Editor*' } 20
"regedit window: $([bool]$w) pid=$($p.Id)"
Start-Sleep 40
if ($w) { Close-Window $w }
