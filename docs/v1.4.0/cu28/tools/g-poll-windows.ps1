# G: for 40 s, every 0.7 s: top-level windows (visible or hidden) of explorer.exe processes other than the shell, and explorer.exe AppsFolder stubs
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class Cu28G {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static List<string> Of(HashSet<uint> pids) { var r = new List<string>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (!pids.Contains(p)) return true; var c = new StringBuilder(128); GetClassName(h, c, 128); var t = new StringBuilder(256); GetWindowText(h, t, 256);
      r.Add("pid=" + p + " handle=" + h.ToInt64() + " " + (IsWindowVisible(h) ? "visible" : "hidden") + " class=" + c + " title=[" + t + "]"); return true; }, IntPtr.Zero); return r; }
}
'@
$t0 = Get-Date; $shell = (Get-Process explorer | Sort-Object StartTime | Select-Object -First 1).Id; $seen = @{}
"start " + $t0.ToString('o') + " shell explorer pid=$shell"
while (((Get-Date) - $t0).TotalSeconds -lt 40) {
  $t = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
  $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
  foreach ($e in (Get-CimInstance Win32_Process -Filter "Name='explorer.exe'")) { if ($e.ProcessId -ne $shell) { [void]$set.Add([uint32]$e.ProcessId); if (-not $seen["p$($e.ProcessId)"]) { $seen["p$($e.ProcessId)"] = 1; "t=$t NEW explorer pid=$($e.ProcessId) cmd=" + $e.CommandLine } } }
  foreach ($w in [Cu28G]::Of($set)) { $k = $w -replace ' title=.*$', ''; if (-not $seen[$k]) { $seen[$k] = 1; "t=$t NEW window $w" } }
  Start-Sleep -Milliseconds 400
}
"end"
