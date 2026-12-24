# cu18 step 3 control: the SAME capture.mjs cases as the Windows user winuser (ssh user, its own HOME and sign-in file), no scheduled task.
$ProgressPreference="SilentlyContinue"; $d="D:\kheira-ci\cu18"; $n="$d\winuser-run"; $u="$d\user-full.txt"; $s="$d\real-system.md"
$node="C:\Program Files\Trellis\bin\node.exe"
Push-Location "C:\ProgramData\Trellis\core"
& $node "$d\capture.mjs" $n J1-winuser-real claude-opus-5-5 - "@$d\x-real.json" $u $s 64000
& $node "$d\capture.mjs" $n J2-winuser-minus-trio claude-opus-5-5 - "@$d\x-g7.json" $u $s 64000
Pop-Location
Get-ChildItem $n | % { "##### " + $_.Name; Get-Content $_.FullName -Encoding UTF8 }
Remove-Item -Recurse -Force $n
