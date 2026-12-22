# E: answer NO (never Yes) to every 'Problem with Shortcut' dialog about blender-launcher.exe, the leftovers of the 'Blender' open-app runs
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class Cu28Win {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  public static string ClickNo(IntPtr dlg) {
    string done = "no button found";
    EnumChildWindows(dlg, (h, l) => { var c = new StringBuilder(64); GetClassName(h, c, 64); var t = new StringBuilder(64); GetWindowText(h, t, 64);
      if (c.ToString() == "Button" && t.ToString().Replace("&", "") == "No") { SendMessage(h, 0x00F5, IntPtr.Zero, IntPtr.Zero); done = "clicked No"; return false; } return true; }, IntPtr.Zero);
    return done;
  }
}
'@
$AE = [System.Windows.Automation.AutomationElement]
Get-Date -Format o
foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
  try { $c = $w.Current } catch { continue }
  if ($c.Name -ne 'Problem with Shortcut' -or $c.ClassName -ne '#32770') { continue }
  $txt = ($w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { try { $_.Current.Name } catch { } }) -join ' '
  if ($txt -notmatch 'blender-launcher\.exe') { "skip handle=$($c.NativeWindowHandle): not about blender-launcher.exe"; continue }
  "handle=$($c.NativeWindowHandle) pid=$($c.ProcessId): " + [Cu28Win]::ClickNo([IntPtr]$c.NativeWindowHandle)
}
Start-Sleep -Seconds 2
"left:"
foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) { try { $c = $w.Current; if ($c.Name -eq 'Problem with Shortcut') { "  still open handle=$($c.NativeWindowHandle)" } } catch { } }
"(end)"
