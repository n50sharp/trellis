# Runs at Medium integrity (task RunLevel Limited): can it see / drive the elevated regedit window?
. "$PSScriptRoot\uia-lib.ps1"
$lvl = ((whoami /groups | Select-String 'Mandatory Label').ToString() -split '\s{2,}')[0].Trim()
"client integrity: $lvl"
$w = Wait-Window { Find-Window -NameLike 'Registry Editor*' } 25
if (-not $w) { 'client: regedit window not visible'; return }
"client sees window: name='$($w.Current.Name)' pid=$($w.Current.ProcessId) cls=$($w.Current.ClassName)"
$snap = Get-UiaSnapshot $w 6 80
"client snapshot nodes: $($snap.Count)  nodes: $((($snap | % { $_.type + ':' + $_.cls + ':' + $_.id }) -join ' ; '))"
$mi = Find-Step $w @{ type = 'MenuItem'; name = 'File' }
"client finds File menu: $([bool]$mi)"
if ($mi) { try { $mi.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand(); 'Expand on File: ok'; Start-Sleep -Milliseconds 500; $mi.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Collapse() } catch { "Expand on File: FAIL $($_.Exception.Message.Split("`n")[0])" } }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace W -Name SI -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);'
try { $w.SetFocus(); 'SetFocus: ok' } catch { "SetFocus: FAIL $($_.Exception.Message.Split("`n")[0])" }
