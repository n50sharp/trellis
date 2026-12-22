# F: every top-level window (visible or not) of every explorer.exe except the shell (read only)
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class Cu28All {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static List<string> All() { var r = new List<string>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var c = new StringBuilder(128); GetClassName(h, c, 128); var t = new StringBuilder(256); GetWindowText(h, t, 256);
      r.Add(p + "|" + h.ToInt64() + "|" + (IsWindowVisible(h) ? "visible" : "hidden") + "|" + c + "|" + t); return true; }, IntPtr.Zero); return r; }
}
'@
Get-Date -Format o
$ex = @{}; Get-Process explorer | ForEach-Object { $ex[[string]$_.Id] = 1 }
foreach ($l in [Cu28All]::All()) { $p = $l.Split('|')[0]; if ($ex[$p] -and $l -notmatch '\|(Shell_TrayWnd|Progman|WorkerW|Shell_SecondaryTrayWnd)\|') { "pid=" + ($l -replace '\|', ' | ') } }
"(end)"
