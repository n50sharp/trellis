foreach ($p in 'C:\Windows\System32\notepad.exe','C:\Windows\System32\calc.exe','C:\Windows\System32\mspaint.exe','C:\Program Files\Google\Google Earth Pro\client\googleearth.exe','C:\Program Files\Microsoft Office\Root\Office16\EXCEL.EXE','C:\Program Files\Blender Foundation\Blender 5.3\blender.exe') { "$p exists=" + (Test-Path -LiteralPath $p -PathType Leaf) }
"where notepad: " + ((Get-Command notepad.exe -ErrorAction SilentlyContinue).Source)
"where blender (PATH): " + ((Get-Command blender.exe -ErrorAction SilentlyContinue).Source)
