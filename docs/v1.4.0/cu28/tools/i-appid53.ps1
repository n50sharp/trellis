# I: in the owner's session, start what the helper would start if its list were fresh: explorer.exe shell:AppsFolder\<5.3 AppID> (as uia-helper.ps1:641 does). Watch 25 s.
Get-Date -Format o
$id = '{6D809377-6AF0-444B-8957-A3773F02200E}\Blender Foundation\Blender 5.3\blender-launcher.exe'
"item in shell:AppsFolder (Shell.Application ParseName): " + $(try { $it = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').ParseName($id); if ($it) { 'found, target=' + $it.ExtendedProperty('System.Link.TargetParsingPath') } else { 'NOT FOUND (null)' } } catch { 'error ' + $_.Exception.Message })
$old = "{6D809377-6AF0-444B-8957-A3773F02200E}\Blender Foundation\Blender 3.5\blender-launcher.exe"
"3.5 item in shell:AppsFolder: " + $(try { $it = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').ParseName($old); if ($it) { 'found, target=' + $it.ExtendedProperty('System.Link.TargetParsingPath') + ' exists=' + (Test-Path -LiteralPath $it.ExtendedProperty('System.Link.TargetParsingPath')) } else { 'NOT FOUND (null)' } } catch { 'error ' + $_.Exception.Message })
& (Join-Path $env:SystemRoot 'explorer.exe') ('shell:AppsFolder\' + $id)
$t0 = Get-Date
while (((Get-Date) - $t0).TotalSeconds -lt 25) { $b = @(Get-Process blender -ErrorAction SilentlyContinue); "t=" + [math]::Round(((Get-Date) - $t0).TotalSeconds, 1) + " blender=" + $b.Count + $(if ($b) { ' pid=' + $b[0].Id + ' mainwindow=[' + $b[0].MainWindowTitle + ']' }); if ($b -and $b[0].MainWindowTitle) { break }; Start-Sleep -Seconds 2 }
