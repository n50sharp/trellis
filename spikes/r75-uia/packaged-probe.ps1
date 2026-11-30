# MSIX-packaged apps (Claude Desktop = Electron, Outlook (new) = WebView2). They cannot be spawned straight from C:\Program Files\WindowsApps,
# and CDP-over-pipe needs handle inheritance, so only the port form is tried. Every launch uses a throw-away profile; only our own pid is killed.
param([string]$Which = 'both', [string]$Variant = 'env')   # Variant: env | policy
$out = 'C:\Users\ngomc\r75-uia\out'; New-Item -ItemType Directory -Force $out | Out-Null
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager { int ActivateApplication([In] string appUserModelId, [In] string arguments, [In] int options, [Out] out uint processId); }
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager {}
public static class Act { public static uint Run(string aumid, string args) { var m = (IApplicationActivationManager)new ApplicationActivationManager(); uint pid; int hr = m.ActivateApplication(aumid, args, 0, out pid); if (hr != 0) throw new Exception("HRESULT 0x" + hr.ToString("X")); return pid; } }
'@
function Probe-Port($ud, $seconds) {
  $f = $null; $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end -and -not $f) { $f = Get-ChildItem $ud -Recurse -Filter DevToolsActivePort -ErrorAction SilentlyContinue | select -First 1; if (-not $f) { Start-Sleep -Milliseconds 500 } }
  if (-not $f) { return 'FAIL: no DevToolsActivePort under the throw-away profile' }
  $port = (Get-Content $f.FullName)[0]
  try { $v = Invoke-RestMethod "http://127.0.0.1:$port/json/version" -TimeoutSec 5; $l = @(Invoke-RestMethod "http://127.0.0.1:$port/json/list" -TimeoutSec 5); "PASS: port $port, $($v.Browser), targets: $((($l | group type | % { "$($_.Name)=$($_.Count)" }) -join ' '))" }
  catch { "PARTIAL: port file present ($port), HTTP failed: $($_.Exception.Message)" }
}
function Kill-Mine($launchedPid, $ud) {
  # kill only processes whose command line contains our throw-away dir (never the owner's own instance)
  Get-CimInstance Win32_Process | ? { $_.CommandLine -and $_.CommandLine -like "*$ud*" } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
if ($Which -in 'both','claude') {
  "== Claude Desktop (MSIX Electron), activation with arguments, isolated profile"
  $ud = Join-Path $env:TEMP ('r75-claude-' + [guid]::NewGuid().ToString('N').Substring(0,6))
  try { $p = [Act]::Run('Claude_pzs8sxrjxfjjc!Claude', "--user-data-dir=`"$ud`" --remote-debugging-port=0"); "activated pid $p"; Probe-Port $ud 25 } catch { "activation failed: $_" }
  Kill-Mine 0 $ud; Start-Sleep 2; Remove-Item $ud -Recurse -Force -ErrorAction SilentlyContinue
}
if ($Which -in 'both','outlook') {
  "== Outlook (new, WebView2), env via registry then activation, isolated WebView2 profile"
  $ud = Join-Path $env:TEMP ('r75-olk-' + [guid]::NewGuid().ToString('N').Substring(0,6)); New-Item -ItemType Directory $ud | Out-Null
  $k = 'HKCU:\Environment'
  $old1 = (Get-ItemProperty $k).WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS; $old2 = (Get-ItemProperty $k).WEBVIEW2_USER_DATA_FOLDER
  "pre-existing values: args=[$old1] udf=[$old2]"
  try {
    $pol = 'HKCU:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
    if ($Variant -eq 'policy') { New-Item $pol -Force | Out-Null; Set-ItemProperty $pol 'olk.exe' '--remote-debugging-port=9231' } else { Set-ItemProperty $k WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS '--remote-debugging-port=9231' }   # WebView2 does not write DevToolsActivePort for port 0 (first attempt), so use a fixed port
    Set-ItemProperty $k WEBVIEW2_USER_DATA_FOLDER $ud
    $p = [Act]::Run('Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows', ''); "activated pid $p"
    $res = 'FAIL: nothing listening on 9231'; $end = (Get-Date).AddSeconds(40)
    while ((Get-Date) -lt $end -and $res -like 'FAIL*') { try { $v = Invoke-RestMethod 'http://127.0.0.1:9231/json/version' -TimeoutSec 3; $l = @(Invoke-RestMethod 'http://127.0.0.1:9231/json/list' -TimeoutSec 3); $res = "PASS: $($v.Browser), targets: $((($l | group type | % { "$($_.Name)=$($_.Count)" }) -join ' ')); target hosts: $((($l | % { ([uri]$_.url).Host }) | sort -Unique) -join ',')" } catch { Start-Sleep -Milliseconds 800 } }
    $res
    # diagnostics: did the app start, and did its WebView2 children get our flags / our profile folder?
    "olk processes: $(@(Get-Process olk -ErrorAction SilentlyContinue).Count)"
    $wv = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | ? { $_.CommandLine -like '*remote-debugging*' -or $_.CommandLine -like "*$ud*" })
    "webview2 children with our flags/profile: $($wv.Count)"
    "flag --remote-debugging-port seen on WebView2 command lines: " + @($wv | ? { $_.CommandLine -like '*remote-debugging-port*' }).Count + " of " + $wv.Count
    "browser-process command line (flags only): " + ((($wv | ? { $_.CommandLine -like '*embedded-browser-webview*' } | select -First 1).CommandLine -split ' --' | select -Skip 1 | % { ($_ -split '=')[0] }) -join ' ')
    "profile dir content: $((Get-ChildItem $ud -ErrorAction SilentlyContinue | % Name) -join ', ')"
  } catch { "activation failed: $_" } finally {
    if ($Variant -eq 'policy') { Remove-ItemProperty $pol 'olk.exe' -ErrorAction SilentlyContinue; if (-not (Get-Item $pol -ErrorAction SilentlyContinue).Property) { Remove-Item $pol -ErrorAction SilentlyContinue } }
    if ($null -eq $old1) { Remove-ItemProperty $k WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -ErrorAction SilentlyContinue } else { Set-ItemProperty $k WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS $old1 }
    if ($null -eq $old2) { Remove-ItemProperty $k WEBVIEW2_USER_DATA_FOLDER -ErrorAction SilentlyContinue } else { Set-ItemProperty $k WEBVIEW2_USER_DATA_FOLDER $old2 }
    "env restored: args=[$((Get-ItemProperty $k).WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS)] udf=[$((Get-ItemProperty $k).WEBVIEW2_USER_DATA_FOLDER)]"
  }
  Get-Process olk -ErrorAction SilentlyContinue | % { Stop-Process -Id $_.Id -Force }   # olk was not running before this probe
  Kill-Mine 0 $ud; Start-Sleep 2; Remove-Item $ud -Recurse -Force -ErrorAction SilentlyContinue
}
