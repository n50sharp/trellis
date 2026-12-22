# Trellis UIA helper (R75-8). One long-lived process in the owner's desktop session (session 1): the UI Automation layer of
# the desktop source. It connects OUT to the Trellis aux on 127.0.0.1:<Port>, proves itself with a one-use token, then answers
# one JSON request per line. Fixed file, no script text is generated at run time (spike section 6: a fixed, signed file looks
# less like macro or keylogger behaviour to an active AV than inline generated code). PowerShell 5.1, in-box assemblies only.
# Spike basis: docs/spikes/r75-uia-spike.md. Ops act through UIA patterns; the one use of SendKeys is closing the scratch tab
# the op opened itself (the Close Tab button exists in the UIA tree only while the pointer hovers it). v1.4.0 cu6a adds
# background input (the 'input' request): a UIA pattern first, else window messages posted to one child window; it never
# moves the real pointer, never types on the system keyboard and never brings a window to the front. v1.4.0 cu6b (design
# docs/v1.4.0/cu0-computer-use-design.md sections 4 and 6.4) adds, ONLY when a request asks for route 'foreground': the
# quiet-input check, bringing the window to the front (level 2) and, with system, SendInput (level 1); and the input desktop
# check (locked screen, UAC prompt) before every act and picture. v1.4.0 cu45 (docs/v1.4.0/cu45/README.md): an app's own dialog
# (Save As, Open) is a window of its own that the app's window OWNS; it counts as that app's window here.
param([Parameter(Mandatory)][int]$Port, [string]$TokenFile = '', [string]$Token = '')
$ErrorActionPreference = 'Stop'
if (-not $Token -and $TokenFile) { $Token = (Get-Content -Raw -Path $TokenFile).Trim(); Remove-Item -Path $TokenFile -ErrorAction SilentlyContinue }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Drawing
$AE = [System.Windows.Automation.AutomationElement]
$uiaAsm = $AE.Assembly.Location; $typesAsm = [System.Windows.Automation.ControlType].Assembly.Location; $wbAsm = [System.Windows.Rect].Assembly.Location

if (-not ('TrellisUiaNative' -as [type])) {
Add-Type -ReferencedAssemblies $uiaAsm, $typesAsm, $wbAsm -TypeDefinition @'
using System; using System.Collections.Concurrent; using System.Runtime.InteropServices; using System.Text; using System.Windows.Automation;
public class TrellisUiaNative {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr tok, int cls, out int info, int len, out int ret);
  /// <summary>1 elevated, 0 not, -1 unknown (access denied reading the token of a process of another integrity).</summary>
  public static int Elevated(int pid) {
    IntPtr p = OpenProcess(0x1000, false, pid); if (p == IntPtr.Zero) return -1;
    try { IntPtr t; if (!OpenProcessToken(p, 8, out t)) return -1;
      try { int e; int r; if (!GetTokenInformation(t, 20, out e, 4, out r)) return -1; return e != 0 ? 1 : 0; } finally { CloseHandle(t); }
    } finally { CloseHandle(p); }
  }
}
public class TrellisUiaRec {
  public ConcurrentQueue<string> Q = new ConcurrentQueue<string>();
  static string J(string s) { if (s == null) return "\"\""; var b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"') b.Append("\\\""); else if (c == '\\') b.Append("\\\\"); else if (c < 32) b.Append("\\u" + ((int)c).ToString("x4")); else b.Append(c); }
    return b.Append('"').ToString(); }
  static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
  void Add(string kind, object src, string value, bool hasValue) {
    try { var e = (AutomationElement)src; var c = e.Current; bool pw = false;
      try { pw = c.IsPassword; } catch { }
      string rid = ""; try { rid = string.Join(".", e.GetRuntimeId()); } catch { }
      string v = pw ? null : value;
      Q.Enqueue("{\"t\":" + Now() + ",\"kind\":" + J(kind) + ",\"controlType\":" + J(c.ControlType.ProgrammaticName.Replace("ControlType.", "")) +
        ",\"automationId\":" + J(c.AutomationId) + ",\"name\":" + J(c.Name) + ",\"className\":" + J(c.ClassName) + ",\"runtimeId\":" + J(rid) +
        (hasValue && v != null ? ",\"value\":" + J(v) : "") + (pw ? ",\"password\":true" : "") + "}");
    } catch { }
  }
  public void Start(AutomationElement root) {
    Automation.AddAutomationEventHandler(InvokePattern.InvokedEvent, root, TreeScope.Subtree, (s, a) => Add("invoke", s, null, false));
    Automation.AddAutomationEventHandler(SelectionItemPattern.ElementSelectedEvent, root, TreeScope.Subtree, (s, a) => Add("select", s, null, false));
    Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, root, TreeScope.Subtree, (s, a) => Add("textchanged", s, null, false));
    Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree, (s, a) => {
      var p = a.Property.ProgrammaticName; var nv = a.NewValue == null ? null : a.NewValue.ToString();
      if (p.EndsWith("ValueProperty")) Add("value", s, nv, true);
      else if (p.EndsWith("ToggleStateProperty")) Add("toggle", s, null, false);
      else if (p.EndsWith("ExpandCollapseStateProperty")) Add("expand", s, null, false);
      else if (p.EndsWith("NameProperty")) Add("name", s, null, false);
    }, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, AutomationElement.NameProperty, ExpandCollapsePattern.ExpandCollapseStateProperty);
    Automation.AddAutomationFocusChangedEventHandler((s, a) => Add("focus", s, null, false));
  }
  public void Stop() { try { Automation.RemoveAllEventHandlers(); } catch { } }
}
'@
}

# R100a (v0.11.5): the pictures of a window. user32 only, no input is sent: PrintWindow asks the window to paint itself.
if (-not ('TrellisUiaShotNative' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class TrellisUiaShotNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
}
'@
}

# v1.4.0 cu6a: background input, level 3 of the design's ladder (docs/v1.4.0/cu0-computer-use-design.md section 4, proven in
# docs/v1.4.0/cu2-input-spike.md: Excel grid click, Notepad right-click, Earth toolbar click). Messages are POSTED to the child
# window under the point, in that child's client coordinates; the real pointer and the focus are never touched (no foreground
# or system input here, that is cu6b). Every key or button posted down is in `held` until its up is posted: ReleaseAll posts
# the ups left (on error, cancel, helper stop, mission stop).
if (-not ('TrellisUiaInput' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public class TrellisUiaInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize; public int flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT pt, uint flags);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT pt);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent, IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)] static extern IntPtr GetTextTimeout(IntPtr h, uint msg, IntPtr w, StringBuilder text, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);

  // cu2: a UWP frame (Calculator: suspended in the background, post-failed err=183) and a WinUI island (Notepad's File menu:
  // state stayed Collapsed) do not take window messages.
  static readonly string[] Refused = { "ApplicationFrameWindow", "ApplicationFrameInputSinkWindow", "Windows.UI.Core.CoreWindow", "Microsoft.UI.Content.DesktopChildSiteBridge", "Windows.UI.Composition.DesktopWindowContentBridge" };

  class Held { public IntPtr H; public uint Up; public IntPtr W; public IntPtr L; public string Name; }
  static readonly List<Held> held = new List<Held>();
  static readonly object gate = new object();

  static Exception Err(string code, string msg) { Exception e = new Exception(msg); e.Data["code"] = code; return e; }
  static string ClassOf(IntPtr h) { StringBuilder b = new StringBuilder(256); GetClassName(h, b, 256); return b.ToString(); }
  static string TextOf(IntPtr h) { StringBuilder b = new StringBuilder(256); GetWindowText(h, b, 256); return b.ToString(); }
  static IntPtr L(int x, int y) { return new IntPtr(unchecked((int)(((uint)(y & 0xFFFF) << 16) | (uint)(x & 0xFFFF)))); }
  static POINT Client(TrellisUiaHit t) { POINT c; c.X = t.ScreenX; c.Y = t.ScreenY; ScreenToClient(t.Child, ref c); return c; }

  public static IntPtr Foreground() { return GetForegroundWindow(); }

  /// <summary>A point in window pixels (0,0 = the frame's top-left) to the deepest visible child window under it. Walks the
  /// window's own children, so a window of another app lying on top of that spot is never the target.</summary>
  public static TrellisUiaHit At(IntPtr top, int wx, int wy) {
    if (!IsWindow(top)) throw Err("uia_no_window", "the window is gone");
    if (IsIconic(top)) throw Err("background_unavailable", "the window is minimised; window messages need it restored (bring it to the front, cu6b)");
    RECT r; if (!GetWindowRect(top, out r)) throw Err("uia_no_window", "could not read the window size");
    int w = r.Right - r.Left; int h = r.Bottom - r.Top;
    if (wx < 0 || wy < 0 || wx >= w || wy >= h) throw Err("uia_outside_window", "the point " + wx + "," + wy + " is outside the window (" + w + " x " + h + ")");
    POINT s; s.X = r.Left + wx; s.Y = r.Top + wy;
    IntPtr cur = top;
    for (int i = 0; i < 32; i++) {
      POINT c = s; ScreenToClient(cur, ref c);
      IntPtr k = ChildWindowFromPointEx(cur, c, 0x1 | 0x2 | 0x4);   // skip invisible, disabled, transparent
      if (k == IntPtr.Zero || k == cur) break;
      cur = k;
    }
    TrellisUiaHit hit = new TrellisUiaHit(); hit.Top = top; hit.Child = cur; hit.Cls = ClassOf(cur); hit.ScreenX = s.X; hit.ScreenY = s.Y;
    return hit;
  }
  /// <summary>A screen point (an element's centre), checked inside the window like a window-pixel point.</summary>
  public static TrellisUiaHit AtScreen(IntPtr top, int sx, int sy) {
    RECT r; if (!IsWindow(top) || !GetWindowRect(top, out r)) throw Err("uia_no_window", "the window is gone");
    return At(top, sx - r.Left, sy - r.Top);
  }
  /// <summary>Where keys go when no point is given: the window thread's focused child when it is inside this window, else the window.</summary>
  public static TrellisUiaHit Focus(IntPtr top) {
    if (!IsWindow(top)) throw Err("uia_no_window", "the window is gone");
    uint pid; uint tid = GetWindowThreadProcessId(top, out pid);
    GUITHREADINFO gi = new GUITHREADINFO(); gi.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    IntPtr f = top;
    if (GetGUIThreadInfo(tid, ref gi) && gi.hwndFocus != IntPtr.Zero && (gi.hwndFocus == top || IsChild(top, gi.hwndFocus))) f = gi.hwndFocus;
    RECT r; GetWindowRect(f, out r);
    TrellisUiaHit hit = new TrellisUiaHit(); hit.Top = top; hit.Child = f; hit.Cls = ClassOf(f); hit.ScreenX = r.Left; hit.ScreenY = r.Top;
    return hit;
  }
  static bool IsTextBox(IntPtr h) { string c = ClassOf(h).ToLowerInvariant(); return c.Contains("edit") || c.Contains("textbox"); }
  /// <summary>cu45: a classic Windows password box, by its own style. UI Automation as this helper reads it shows a classic box as
  /// a plain Pane (docs/v1.4.0/cu36-fulltest-144-diagnose.md E2), so its IsPassword alone does not tell.</summary>
  public static bool IsPasswordBox(IntPtr h) {
    if (h == IntPtr.Zero || !IsTextBox(h)) return false;
    if ((GetWindowLong(h, -16) & 0x20) != 0) return true;   // GWL_STYLE, ES_PASSWORD
    IntPtr ch; return SendMessageTimeout(h, 0xD2, IntPtr.Zero, IntPtr.Zero, 0x2, 500, out ch) != IntPtr.Zero && ch != IntPtr.Zero;   // EM_GETPASSWORDCHAR
  }
  static void NoPassword(TrellisUiaHit t) { if (IsPasswordBox(t.Child)) throw Err("uia_not_supported", "a password field is never written by an agent; the owner types it"); }
  /// <summary>cu45: what a classic text box holds now; null when this is no such box, a password box, or longer than 64 K.</summary>
  public static string BoxText(IntPtr h) {
    if (h == IntPtr.Zero || !IsTextBox(h) || IsPasswordBox(h)) return null;
    IntPtr n; if (SendMessageTimeout(h, 0xE, IntPtr.Zero, IntPtr.Zero, 0x2, 1000, out n) == IntPtr.Zero || n.ToInt64() > 65536) return null;
    StringBuilder b = new StringBuilder((int)n.ToInt64() + 1);
    return GetTextTimeout(h, 0xD, new IntPtr(b.Capacity), b, 0x2, 1000, out n) == IntPtr.Zero ? null : b.ToString();
  }
  /// <summary>Refuses what cu2 measured as not delivered, and a window that does not answer, instead of posting into the void.</summary>
  public static void Check(TrellisUiaHit t) {
    string topCls = ClassOf(t.Top);
    foreach (string c in Refused) {
      if (topCls == c || t.Cls == c) throw Err("background_unavailable", "this part of the window is a " + c + " (a UWP or WinUI surface): background window messages do not reach it. Click an element that has a UIA pattern, or bring the app to the front (cu6b)");
    }
    // cu2 14:57:42..14:58:03: Google Earth's 3D view (OpenGL) showed no change for double-click, right-click, wheel, drag or keys
    if (t.Cls.StartsWith("Qt") && TextOf(t.Child) == "RenderWidgetWindow") throw Err("background_unavailable", "Google Earth's 3D view does not take background input; bring it to the front (cu6b)");
    IntPtr res;
    if (SendMessageTimeout(t.Child, 0, IntPtr.Zero, IntPtr.Zero, 0x2, 1000, out res) == IntPtr.Zero) throw Err("background_unavailable", "the window does not answer (suspended or busy), so window messages would not be handled");
  }

  static void Post(IntPtr h, uint msg, IntPtr w, IntPtr l) {
    if (PostMessage(h, msg, w, l)) return;
    int e = Marshal.GetLastWin32Error();
    if (e == 5) throw Err("uia_elevated", "Windows refused the message: the app runs with higher rights than Kheira");
    throw Err("background_unavailable", "Windows did not take the message (error " + e + ")");
  }
  /// <summary>Posts a down and keeps its up in `held` (kept first, so even a half-done post is let go).</summary>
  static void Press(IntPtr h, uint down, uint up, IntPtr w, IntPtr l, IntPtr upW, IntPtr upL, string name) {
    Held x = new Held(); x.H = h; x.Up = up; x.W = upW; x.L = upL; x.Name = name;
    lock (gate) { held.Add(x); }
    Post(h, down, w, l);
  }
  static void Lift(IntPtr h, uint up, IntPtr w, IntPtr l, string name) {
    Post(h, up, w, l);
    lock (gate) {
      for (int i = held.Count - 1; i >= 0; i--) { if (held[i].H == h && held[i].Up == up && held[i].Name == name) { held.RemoveAt(i); break; } }
    }
  }
  /// <summary>Posts the up of every key and button still held, last pressed first. Answers how many there were.</summary>
  public static int ReleaseAll() {
    List<Held> all;
    lock (gate) { all = new List<Held>(held); held.Clear(); }
    for (int i = all.Count - 1; i >= 0; i--) { PostMessage(all[i].H, all[i].Up, all[i].W, all[i].L); }
    return all.Count;
  }

  /// <summary>WM_MOUSEMOVE (hover), then down/up; a double click adds WM_xBUTTONDBLCLK/up like Windows does.</summary>
  public static string Click(TrellisUiaHit t, string button, int count) {
    bool right = button == "right";
    uint down = right ? 0x204u : 0x201u; uint up = right ? 0x205u : 0x202u; uint dbl = right ? 0x206u : 0x203u;
    IntPtr mk = new IntPtr(right ? 0x2 : 0x1);
    POINT c = Client(t); IntPtr l = L(c.X, c.Y);
    Post(t.Child, 0x200, IntPtr.Zero, l);
    Press(t.Child, down, up, mk, l, IntPtr.Zero, l, button);
    Lift(t.Child, up, IntPtr.Zero, l, button);
    if (count == 2) { Press(t.Child, dbl, up, mk, l, IntPtr.Zero, l, button); Lift(t.Child, up, IntPtr.Zero, l, button); }
    return right ? "WM_RBUTTONDOWN/UP" : (count == 2 ? "WM_LBUTTONDOWN/UP/DBLCLK" : "WM_LBUTTONDOWN/UP");
  }
  /// <summary>Left down at a, moves in steps (to a's child, in its coordinates, like a captured pointer), up at b.</summary>
  public static string Drag(TrellisUiaHit a, TrellisUiaHit b, int steps, int stepMs) {
    if (steps < 1) steps = 1; if (steps > 50) steps = 50; if (stepMs < 0) stepMs = 0; if (stepMs > 100) stepMs = 100;
    POINT ca = Client(a); IntPtr la = L(ca.X, ca.Y);
    Post(a.Child, 0x200, IntPtr.Zero, la);
    Press(a.Child, 0x201, 0x202, new IntPtr(0x1), la, IntPtr.Zero, la, "left");
    POINT last = ca;
    for (int i = 1; i <= steps; i++) {
      Thread.Sleep(stepMs);
      POINT p; p.X = a.ScreenX + (b.ScreenX - a.ScreenX) * i / steps; p.Y = a.ScreenY + (b.ScreenY - a.ScreenY) * i / steps;
      ScreenToClient(a.Child, ref p);
      Post(a.Child, 0x200, new IntPtr(0x1), L(p.X, p.Y)); last = p;
    }
    Lift(a.Child, 0x202, IntPtr.Zero, L(last.X, last.Y), "left");
    return "WM_LBUTTONDOWN/MOUSEMOVE/UP";
  }
  /// <summary>One wheel message per notch (120). Wheel messages carry SCREEN coordinates. dy > 0 scrolls down, dx > 0 right.</summary>
  public static string Scroll(TrellisUiaHit t, int dy, int dx) {
    IntPtr l = L(t.ScreenX, t.ScreenY);
    int vd = dy > 0 ? -120 : 120; int hd = dx > 0 ? 120 : -120;
    for (int i = 0; i < Math.Abs(dy); i++) Post(t.Child, 0x20A, new IntPtr(unchecked((int)((uint)(vd & 0xFFFF) << 16))), l);
    for (int i = 0; i < Math.Abs(dx); i++) Post(t.Child, 0x20E, new IntPtr(unchecked((int)((uint)(hd & 0xFFFF) << 16))), l);
    return dx != 0 && dy == 0 ? "WM_MOUSEHWHEEL" : "WM_MOUSEWHEEL";
  }
  /// <summary>WM_CHAR per UTF-16 unit; a line break is sent as Enter's character (CR).</summary>
  public static string Type(TrellisUiaHit t, string text) {
    NoPassword(t);
    for (int i = 0; i < text.Length; i++) {
      char ch = text[i];
      if (ch == '\r') continue;
      if (ch == '\n') ch = '\r';
      Post(t.Child, 0x102, new IntPtr(ch), new IntPtr(1));
    }
    return "WM_CHAR";
  }
  static bool Extended(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E; }
  static IntPtr KeyL(int vk, bool up, bool alt) {
    uint l = 1u | (MapVirtualKey((uint)vk, 0) << 16);
    if (Extended(vk)) l |= 1u << 24;
    if (alt) l |= 1u << 29;
    if (up) l |= (1u << 30) | (1u << 31);
    return new IntPtr(unchecked((int)l));
  }
  /// <summary>Modifiers down, the key down/up, modifiers up (last first). With alt the SYS key messages, as Windows sends them.</summary>
  public static string Key(TrellisUiaHit t, int[] mods, int vk) {
    NoPassword(t);
    bool alt = Array.IndexOf(mods, 0x12) >= 0;
    uint down = alt ? 0x104u : 0x100u; uint up = alt ? 0x105u : 0x101u;
    foreach (int m in mods) Press(t.Child, down, up, new IntPtr(m), KeyL(m, false, alt), new IntPtr(m), KeyL(m, true, alt), "vk" + m);
    Press(t.Child, down, up, new IntPtr(vk), KeyL(vk, false, alt), new IntPtr(vk), KeyL(vk, true, alt), "vk" + vk);
    Lift(t.Child, up, new IntPtr(vk), KeyL(vk, true, alt), "vk" + vk);
    for (int i = mods.Length - 1; i >= 0; i--) Lift(t.Child, up, new IntPtr(mods[i]), KeyL(mods[i], true, alt), "vk" + mods[i]);
    return alt ? "WM_SYSKEYDOWN/UP" : "WM_KEYDOWN/UP";
  }
}
public class TrellisUiaHit { public IntPtr Top; public IntPtr Child; public string Cls; public int ScreenX; public int ScreenY; }
'@
}

# v1.4.0 cu6b: the input desktop check (before every act and picture), the quiet-input check, and the foreground route: level 2
# brings the window to the front, level 1 sends system keyboard/mouse input (SendInput) to it. Design docs/v1.4.0/
# cu0-computer-use-design.md sections 4 and 6.4. ONLY InputAct calls Front or the system verbs, and only when the request asks
# for route 'foreground' (and system for SendInput): the owner's yes is checked by the driver (cu8), never decided here.
# SendInput keys and buttons pressed down are in `held` until their up is sent; ReleaseAll sends the ups left.
if (-not ('TrellisUiaFront' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public class TrellisUiaFront {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO li);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  delegate bool EachWindow(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow f, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder info, int len, out int needed);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);

  class Held { public INPUT Up; public string Name; }
  static readonly List<Held> held = new List<Held>();
  static readonly object gate = new object();
  // our own SendInput resets GetLastInputInfo too: the span of our last send (tick counts), so it is not taken for the owner's
  static uint ownFrom, ownTo; static bool ownSet;

  static Exception Err(string code, string msg) { Exception e = new Exception(msg); e.Data["code"] = code; return e; }
  static uint Now() { return unchecked((uint)Environment.TickCount); }

  // --- the input desktop (design 6.4) ---
  /// <summary>The name of the desktop that takes the input now ("Default" for the owner's), or "" when Windows refuses to open
  /// it, which is what a locked session (Winlogon) gives a normal user process.</summary>
  public static string InputDesktop() {
    IntPtr d = OpenInputDesktop(0, false, 0x0001);   // DESKTOP_READOBJECTS
    if (d == IntPtr.Zero) return "";
    try {
      StringBuilder b = new StringBuilder(256); int need;
      return GetUserObjectInformation(d, 2, b, b.Capacity * 2, out need) ? b.ToString() : "";   // UOI_NAME
    } finally { CloseDesktop(d); }
  }
  /// <summary>A UAC prompt is up: consent.exe runs in this session (it shows the prompt on the secure desktop).</summary>
  public static bool ConsentPrompt() {
    int mine = Process.GetCurrentProcess().SessionId; bool found = false;
    foreach (Process p in Process.GetProcessesByName("consent")) { try { if (p.SessionId == mine) found = true; } catch { } finally { p.Dispose(); } }
    return found;
  }
  /// <summary>Same table as classifyInputDesktop in helper.ts: UAC prompt -> secure_desktop; Default -> ok; else desktop_locked.</summary>
  public static string DesktopState() {
    if (ConsentPrompt()) return "secure_desktop";
    return string.Equals(InputDesktop(), "Default", StringComparison.OrdinalIgnoreCase) ? "ok" : "desktop_locked";
  }
  /// <summary>Before every act and picture: a locked screen or a UAC prompt stops it here, before anything is sent.</summary>
  public static void Gate() {
    string s = DesktopState();
    if (s == "desktop_locked") throw Err("desktop_locked", "the screen is locked; nothing was sent and no picture was taken");
    if (s == "secure_desktop") throw Err("secure_desktop", "a Windows administrator prompt (UAC) is on the screen; nothing was sent, and Kheira never answers it");
  }

  // --- the quiet-input check (design 4, DSH inputGap) ---
  /// <summary>Milliseconds since the owner last touched keyboard or mouse; input stamped inside our own last send does not count.</summary>
  public static long IdleMs() {
    LASTINPUTINFO li = new LASTINPUTINFO(); li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (!GetLastInputInfo(ref li)) return -1;
    lock (gate) { if (ownSet && unchecked(li.dwTime - ownFrom) <= unchecked(ownTo - ownFrom) + 200u) return long.MaxValue; }
    return unchecked(Now() - li.dwTime);
  }
  public static void Quiet(int ms) {
    long idle = IdleMs();
    if (idle >= 0 && idle < ms) throw Err("user_active", "the owner used the keyboard or mouse in the last " + (ms / 1000) + " s; Kheira does not take the pointer or the focus from the owner. It tries again when the machine is quiet");
  }

  // --- cu45: an app's own dialogs (Save As, Open) ---
  // A dialog is a top-level window of its own, OWNED by the app's window. The owner chain decides, never the process id alone: a
  // packaged app's picker may run in another process, and two windows of one program are not each other's.
  static readonly string[] Prompts = { "consent", "credentialuibroker", "logonui", "smartscreen" };
  /// <summary>TrellisUiaNative.Elevated (another assembly); not set when the helper itself is elevated.</summary>
  public static Func<int, int> Admin;
  static string ProgramOf(uint pid) { try { using (Process p = Process.GetProcessById((int)pid)) return p.ProcessName; } catch { return ""; } }
  static bool Chain(IntPtr h, IntPtr top) {
    for (int i = 0; i < 32 && h != IntPtr.Zero; i++) { if (h == top) return true; h = GetWindow(h, 4); }   // GW_OWNER
    return false;
  }
  /// <summary>Why Kheira never touches this window although the app owns it, or null: a Windows security prompt, or a window of
  /// another process that runs as administrator (or whose rights Windows does not tell).</summary>
  static Exception Refusal(IntPtr h, IntPtr top) {
    uint p, t; GetWindowThreadProcessId(h, out p); GetWindowThreadProcessId(top, out t);
    if (Array.IndexOf(Prompts, ProgramOf(p).ToLowerInvariant()) >= 0) return Err("secure_desktop", "a Windows security prompt is on the screen; nothing was sent, and Kheira never answers it");
    if (p != t && Admin != null && Admin((int)p) != 0) return Err("uia_elevated", "the app shows a window that runs as administrator; Kheira cannot drive it");
    return null;
  }
  /// <summary>Is h the app's window `top` or a window it owns (its dialog, that dialog's own question)? Throws for one Kheira never touches.</summary>
  static bool Own(IntPtr h, IntPtr top) {
    h = GetAncestor(h, 2);
    if (!Chain(h, top)) return false;
    Exception no = Refusal(h, top); if (no != null) throw no;
    return true;
  }
  /// <summary>The window of the app that takes the input now: the one in front when it is the app's; else `top`, or, when a dialog
  /// has disabled that, its last active popup.</summary>
  public static IntPtr Acting(IntPtr top) {
    IntPtr w = GetAncestor(GetForegroundWindow(), 2);
    if (!Own(w, top)) w = top;
    for (int i = 0; i < 32 && !IsWindowEnabled(w); i++) {
      IntPtr p = GetLastActivePopup(w);
      if (p == w || !IsWindowVisible(p) || !Own(p, top)) break;
      w = p;
    }
    return w;
  }
  /// <summary>The top-level window a child or an element's window sits in when it is the app's, else `top`.</summary>
  public static IntPtr WindowOf(IntPtr h, IntPtr top) { IntPtr r = GetAncestor(h, 2); return Own(r, top) ? r : top; }
  /// <summary>The window of the app a point of `top` lands on: its open dialog where that lies over the point, else `top`.</summary>
  public static IntPtr WindowAt(IntPtr top, int sx, int sy) {
    IntPtr w = Acting(top); RECT r;
    return w != top && GetWindowRect(w, out r) && sx >= r.Left && sy >= r.Top && sx < r.Right && sy < r.Bottom ? w : top;
  }
  public static IntPtr OwnerOf(IntPtr h) { return GetWindow(h, 4); }
  /// <summary>The owned windows on the screen a person would call a window: a dialog (#32770) or one with a title, not a tooltip
  /// or another window that never takes the focus, not a hidden (cloaked) one and not one Kheira never touches.</summary>
  public static IntPtr[] Dialogs() {
    List<IntPtr> got = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      int cloaked;
      if (!IsWindowVisible(h) || GetWindow(h, 4) == IntPtr.Zero || (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0)) return true;
      StringBuilder c = new StringBuilder(256); GetClassName(h, c, 256); string cls = c.ToString();
      if (cls != "#32770" && (GetWindowTextLength(h) == 0 || cls == "tooltips_class32" || (GetWindowLong(h, -20) & 0x08000020) != 0)) return true;   // WS_EX_NOACTIVATE, WS_EX_TRANSPARENT
      if (Refusal(h, GetAncestor(h, 3)) == null) got.Add(h);
      return true;
    }, IntPtr.Zero);
    return got.ToArray();
  }

  // --- level 2: bring the window to the front ---
  /// <summary>Restores a minimised window and brings it to the front (cu45: the app's open dialog when that has disabled it); refuses
  /// plainly when Windows does not let it. A dialog of the app that is in front already stays there.</summary>
  public static void Front(IntPtr target) {
    if (!IsWindow(target)) throw Err("uia_no_window", "the window is gone");
    if (IsIconic(target)) ShowWindow(target, 9);   // SW_RESTORE
    IntPtr top = Acting(target);
    if (GetForegroundWindow() != top && !SetForegroundWindow(top)) {
      // Windows lets only the foreground thread hand the front over: join its input queue for the call, then leave it
      uint pid; uint ft = GetWindowThreadProcessId(GetForegroundWindow(), out pid); uint me = GetCurrentThreadId();
      bool att = ft != 0 && ft != me && AttachThreadInput(me, ft, true);
      try { BringWindowToTop(top); SetForegroundWindow(top); } finally { if (att) AttachThreadInput(me, ft, false); }
    }
    for (int i = 0; i < 20 && GetForegroundWindow() != top; i++) Thread.Sleep(25);
    if (GetForegroundWindow() != top) throw Err("background_unavailable", "Windows did not let Kheira bring the window to the front");
    Thread.Sleep(150);   // a suspended UWP app (Calculator, cu2) resumes when it comes to the front
  }

  // --- level 1: system input (SendInput) to the window in front ---
  static INPUT Mouse(uint flags, int dx, int dy, uint data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags; return i; }
  static INPUT Kbd(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static void Send(INPUT x) {
    uint t0 = Now();
    uint n = SendInput(1, new INPUT[] { x }, Marshal.SizeOf(typeof(INPUT)));
    lock (gate) { if (!ownSet || unchecked(t0 - ownTo) > 2000u) ownFrom = t0; ownTo = Now(); ownSet = true; }
    if (n != 1) throw Err("background_unavailable", "Windows did not take the system input (error " + Marshal.GetLastWin32Error() + ")");
  }
  /// <summary>The app (its window or a dialog it owns) must still be in front before each piece of input; otherwise the rest is not
  /// sent. Answers the window that is in front.</summary>
  static IntPtr Guard(IntPtr top) { IntPtr f = GetForegroundWindow(); if (!Own(f, top)) throw Moved(); return f; }
  static Exception Moved() { return Err("user_active", "the window is no longer in front (the focus moved); nothing more was sent"); }
  /// <summary>Keys go to whatever has the focus, so a text or key stops as soon as ANY other window comes to the front, also a
  /// question of the same app: the rest of a text must not answer it.</summary>
  static void Still(IntPtr front) { if (GetForegroundWindow() != front) throw Moved(); }
  static void Down(INPUT down, INPUT up, string name) {
    Held x = new Held(); x.Up = up; x.Name = name;
    lock (gate) { held.Add(x); }
    Send(down);
  }
  static void Up(INPUT up, string name) {
    Send(up);
    lock (gate) { for (int i = held.Count - 1; i >= 0; i--) { if (held[i].Name == name) { held.RemoveAt(i); break; } } }
  }
  /// <summary>Sends the up of every system key and button still held, last pressed first. Answers how many there were.</summary>
  public static int ReleaseAll() {
    List<Held> all;
    lock (gate) { all = new List<Held>(held); held.Clear(); }
    for (int i = all.Count - 1; i >= 0; i--) { try { SendInput(1, new INPUT[] { all[i].Up }, Marshal.SizeOf(typeof(INPUT))); } catch { } }
    return all.Count;
  }
  /// <summary>A screen point to absolute SendInput units over the whole virtual screen; the app (its window or a dialog it owns) must be on top there.</summary>
  static INPUT MoveTo(IntPtr top, int sx, int sy) {
    POINT p; p.X = sx; p.Y = sy;
    IntPtr under = WindowFromPoint(p);
    if (under == IntPtr.Zero || !Own(under, top)) throw Err("background_unavailable", "another window covers that point; Kheira does not click into it");
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    if (vw < 2 || vh < 2) throw Err("background_unavailable", "could not read the screen size");
    return Mouse(0x0001 | 0x4000 | 0x8000, (int)(((long)(sx - vx) * 65535) / (vw - 1)), (int)(((long)(sy - vy) * 65535) / (vh - 1)), 0);   // MOVE | VIRTUALDESK | ABSOLUTE
  }
  public static string Click(IntPtr top, int sx, int sy, string button, int count) {
    bool right = button == "right"; uint down = right ? 0x0008u : 0x0002u; uint up = right ? 0x0010u : 0x0004u;
    Guard(top); Send(MoveTo(top, sx, sy));
    for (int i = 0; i < (count == 2 ? 2 : 1); i++) { Guard(top); Down(Mouse(down, 0, 0, 0), Mouse(up, 0, 0, 0), button); Up(Mouse(up, 0, 0, 0), button); }
    return "SendInput";
  }
  public static string Drag(IntPtr top, int ax, int ay, int bx, int by, int steps, int stepMs) {
    if (steps < 1) steps = 1; if (steps > 50) steps = 50; if (stepMs < 0) stepMs = 0; if (stepMs > 100) stepMs = 100;
    MoveTo(top, bx, by);   // both ends on the window, before anything is pressed
    Guard(top); Send(MoveTo(top, ax, ay));
    Guard(top); Down(Mouse(0x0002, 0, 0, 0), Mouse(0x0004, 0, 0, 0), "left");
    for (int i = 1; i <= steps; i++) {
      Thread.Sleep(stepMs); Guard(top);
      int x = ax + (bx - ax) * i / steps; int y = ay + (by - ay) * i / steps;
      int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
      Send(Mouse(0x0001 | 0x4000 | 0x8000, (int)(((long)(x - vx) * 65535) / (vw - 1)), (int)(((long)(y - vy) * 65535) / (vh - 1)), 0));
    }
    Up(Mouse(0x0004, 0, 0, 0), "left");
    return "SendInput";
  }
  /// <summary>One wheel notch (120) per step at the point. dy > 0 scrolls down, dx > 0 right.</summary>
  public static string Scroll(IntPtr top, int sx, int sy, int dy, int dx) {
    Guard(top); Send(MoveTo(top, sx, sy));
    for (int i = 0; i < Math.Abs(dy); i++) { Guard(top); Send(Mouse(0x0800, 0, 0, unchecked((uint)(dy > 0 ? -120 : 120)))); }
    for (int i = 0; i < Math.Abs(dx); i++) { Guard(top); Send(Mouse(0x1000, 0, 0, unchecked((uint)(dx > 0 ? 120 : -120)))); }
    return "SendInput";
  }
  // cu47: letters sent faster than about one per 15 ms come out wrong in Notepad while it checks spelling: "proof" became "fffff",
  // 20 of 20 times; with 20 ms between them 0 of 20, twice (docs/v1.4.0/cu47/README.md). helper.ts `input` gives up after
  // 30 s, so a text that takes longer than TypeMs stops 5 s before that (room for Front and the focus check) and the answer still says how much was typed.
  const int LetterGapMs = 20;
  public static int TypeMs = 25000;
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  static bool[] KeysDown() { bool[] d = new bool[255]; for (int vk = 1; vk < 255; vk++) d[vk] = GetAsyncKeyState(vk) < 0; return d; }
  /// <summary>Did the owner touch mouse or keyboard since typing began: the pointer moved, a key or button is down that was not, or
  /// there is input newer than our own last send. The time alone is not enough: Windows' clock steps by about 16 ms, and 2 of 7 real
  /// key presses fell in the same step as our own letter (cu47).</summary>
  static bool OwnerTouched(POINT at, bool[] down) {
    POINT now; if (GetCursorPos(out now) && (now.X != at.X || now.Y != at.Y)) return true;
    bool[] keys = KeysDown(); for (int vk = 1; vk < 255; vk++) if (keys[vk] && !down[vk]) return true;
    LASTINPUTINFO li = new LASTINPUTINFO(); li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    lock (gate) { return GetLastInputInfo(ref li) && unchecked((int)(li.dwTime - ownTo)) > 0; }
  }
  /// <summary>Each UTF-16 unit as a Unicode key press to the focused control; a line break is Enter. Stops when another window comes
  /// to the front or the owner touches mouse or keyboard.</summary>
  public static string Type(IntPtr top, string text) {
    IntPtr front = Guard(top); Stopwatch clock = Stopwatch.StartNew(); bool first = true;
    POINT at; GetCursorPos(out at); bool[] down = KeysDown();
    for (int i = 0; i < text.Length; i++) {
      char ch = text[i];
      if (ch == '\r') continue;
      if (!first) {
        Thread.Sleep(LetterGapMs);
        if (OwnerTouched(at, down)) throw Err("user_active", "the owner used the keyboard or mouse while Kheira was typing; only the first " + i + " of " + text.Length + " characters were sent");
        if (clock.ElapsedMilliseconds > TypeMs) throw Err("uia_timeout", "the text is too long for one go: only the first " + i + " of " + text.Length + " characters were typed. Type the rest from there, not the whole text again");
      }
      first = false;
      INPUT d = ch == '\n' ? Kbd(0x0D, 0, 0) : Kbd(0, ch, 0x0004);
      INPUT u = ch == '\n' ? Kbd(0x0D, 0, 0x0002) : Kbd(0, ch, 0x0004 | 0x0002);
      Still(front); Down(d, u, "char"); Up(u, "char");
    }
    return "SendInput";
  }
  static uint KeyFlags(int vk) { return ((vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E) ? 0x0001u : 0u; }   // EXTENDEDKEY
  /// <summary>Modifiers down, the key down/up, modifiers up (last first).</summary>
  public static string Key(IntPtr top, int[] mods, int vk) {
    IntPtr front = Guard(top);
    foreach (int m in mods) { Still(front); Down(Kbd((ushort)m, 0, KeyFlags(m)), Kbd((ushort)m, 0, KeyFlags(m) | 0x0002), "vk" + m); }
    Still(front); Down(Kbd((ushort)vk, 0, KeyFlags(vk)), Kbd((ushort)vk, 0, KeyFlags(vk) | 0x0002), "vk" + vk);
    Up(Kbd((ushort)vk, 0, KeyFlags(vk) | 0x0002), "vk" + vk);
    for (int i = mods.Length - 1; i >= 0; i--) Up(Kbd((ushort)mods[i], 0, KeyFlags(mods[i]) | 0x0002), "vk" + mods[i]);
    return "SendInput";
  }
}
'@
}

$script:cache = @{}      # handle -> @{ runtimeId -> element } from the last snapshot of that window
$script:selfElevated = ([TrellisUiaNative]::Elevated($PID) -eq 1)
if (-not $script:selfElevated) { [TrellisUiaFront]::Admin = [System.Delegate]::CreateDelegate([System.Func[int, int]], [TrellisUiaNative].GetMethod('Elevated')) }
$script:rec = $null
$script:recId = $null

function UiaErr([string]$code, [string]$msg) { $e = New-Object System.Exception($msg); $e.Data['code'] = $code; throw $e }
function CtName($el) { $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '') }
function Rid($el) { try { ($el.GetRuntimeId() -join '.') } catch { '' } }
function Patterns($el) { try { @($el.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName -replace 'PatternIdentifiers.Pattern$', '' -replace 'Identifiers.Pattern$', '' }) } catch { @() } }
function WinInfo($w) {
  $c = $w.Current; $proc = ''
  try { $proc = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch { }
  [ordered]@{ handle = [string]$c.NativeWindowHandle; title = $c.Name; className = $c.ClassName; pid = $c.ProcessId; process = $proc }
}
function TopWindows { $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition) }
# cu45: the open dialogs of apps (Save As, Open). UI Automation lists an owned window below its owner, not among the top windows.
function DialogWindows { foreach ($h in [TrellisUiaFront]::Dialogs()) { try { $AE::FromHandle($h) } catch { } } }   # it closed while we looked
function FindWin([string]$handle) {
  foreach ($w in (TopWindows)) { if ([string]$w.Current.NativeWindowHandle -eq $handle) { return $w } }
  foreach ($w in (DialogWindows)) { try { if ([string]$w.Current.NativeWindowHandle -eq $handle) { return $w } } catch { } }
  UiaErr 'uia_no_window' "window $handle is gone"
}
# The `windows` answer: the top windows, then the dialogs; a window another one on the list owns says so (`owner`, its handle).
function WindowList {
  $list = [System.Collections.ArrayList]::new(); $seen = @{}
  foreach ($w in @(@(TopWindows) + @(DialogWindows))) {
    try { $i = WinInfo $w } catch { continue }
    if ((-not $i.title -and -not $i.className) -or $seen.ContainsKey($i.handle)) { continue }
    $seen[$i.handle] = $true; [void]$list.Add($i)
  }
  foreach ($i in $list) {
    $o = [TrellisUiaFront]::OwnerOf([IntPtr][int64]$i.handle)
    for ($n = 0; $n -lt 32 -and $o -ne [IntPtr]::Zero; $n++) {
      if ($seen.ContainsKey([string]$o.ToInt64())) { $i['owner'] = [string]$o.ToInt64(); break }
      $o = [TrellisUiaFront]::OwnerOf($o)
    }
  }
  $list.ToArray()
}
# v1.4.0 cu29: the words a window shows (its Text elements, in order), to tell the owner what a window of Windows' own shell says
function WindowWords($w) {
  $isText = [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
  (@($w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $isText) | ForEach-Object { [string]$_.Current.Name } | Where-Object { $_ }) -join ' ')
}
function Snap($win, [int]$maxNodes, [int]$maxDepth) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $nodes = New-Object System.Collections.ArrayList; $map = @{}; $script:n = 0; $script:trunc = $false
  function Walk($el, [int]$depth, [string]$parent) {
    if ($script:n -ge $maxNodes) { $script:trunc = $true; return }
    if ($depth -gt $maxDepth) { return }
    try { $c = $el.Current } catch { return }   # UWP trees throw 'Unrecognized error' on elements that vanish mid-walk
    $script:n++; $ref = "e$($script:n)"; $rid = Rid $el
    $pats = Patterns $el; $ct = $c.ControlType.ProgrammaticName.Replace('ControlType.', '')
    $o = [ordered]@{ ref = $ref; runtimeId = $rid; depth = $depth; controlType = $ct; name = $c.Name; automationId = $c.AutomationId; className = $c.ClassName; enabled = $c.IsEnabled; offscreen = $c.IsOffscreen; patterns = @($pats) }
    if ($parent) { $o['parent'] = $parent }
    $r = $c.BoundingRectangle; if (-not $r.IsEmpty) { $o['rect'] = [ordered]@{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
    if ($pats -contains 'SelectionItem') { try { $o['selected'] = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { } }
    try { if ($c.IsPassword -or ($c.NativeWindowHandle -and [TrellisUiaInput]::IsPasswordBox([IntPtr][int64]$c.NativeWindowHandle))) { $o['password'] = $true } } catch { }
    [void]$nodes.Add($o); $map[$rid] = $el
    $k = try { $walker.GetFirstChild($el) } catch { $null }
    while ($k) { Walk $k ($depth + 1) $ref; $k = try { $walker.GetNextSibling($k) } catch { $null } }
  }
  Walk $win 0 ''
  $script:cache[[string]$win.Current.NativeWindowHandle] = $map
  [ordered]@{ window = (WinInfo $win); nodes = @($nodes); truncated = $script:trunc }
}
function Elem([string]$handle, [string]$rid) {
  $m = $script:cache[$handle]; if ($m -and $m.ContainsKey($rid)) { $el = $m[$rid]; try { [void]$el.Current.Name; return $el } catch { UiaErr 'uia_stale' 'the element is gone' } }
  UiaErr 'uia_stale' 'the element is not in the last snapshot of this window'
}
function Pat($el, $pattern, [string]$label) { try { $el.GetCurrentPattern($pattern) } catch { UiaErr 'uia_not_supported' "$(CtName $el) does not support $label" } }
function Act($el, [string]$verb, $value) {
  switch ($verb) {
    'invoke'   { (Pat $el ([System.Windows.Automation.InvokePattern]::Pattern) 'Invoke').Invoke() }
    'toggle'   { (Pat $el ([System.Windows.Automation.TogglePattern]::Pattern) 'Toggle').Toggle() }
    'select'   { (Pat $el ([System.Windows.Automation.SelectionItemPattern]::Pattern) 'SelectionItem').Select() }
    'expand'   { (Pat $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern) 'ExpandCollapse').Expand() }
    'collapse' { (Pat $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern) 'ExpandCollapse').Collapse() }
    'focus'    { try { $el.SetFocus() } catch { UiaErr 'uia_not_supported' 'the element cannot receive focus' } }
    'setvalue' { (Pat $el ([System.Windows.Automation.ValuePattern]::Pattern) 'Value').SetValue([string]$value) }
    default    { UiaErr 'uia_failed' "unknown verb $verb" }
  }
}
function ReadOf($el, [string]$what) {
  switch ($what) {
    'Name'  { $el.Current.Name }
    'Value' { (Pat $el ([System.Windows.Automation.ValuePattern]::Pattern) 'Value').Current.Value }
    'Text'  { (Pat $el ([System.Windows.Automation.TextPattern]::Pattern) 'Text').DocumentRange.GetText(-1) }
    default { UiaErr 'uia_failed' "unknown read $what" }
  }
}
function CloseCreated($win, $el) {
  $ct = CtName $el
  if ($ct -eq 'Window') { (Pat $el ([System.Windows.Automation.WindowPattern]::Pattern) 'Window').Close(); return }
  if ($ct -ne 'TabItem') { UiaErr 'uia_not_supported' "only a scratch tab or window is closed, not a $ct" }
  $sel = Pat $el ([System.Windows.Automation.SelectionItemPattern]::Pattern) 'SelectionItem'
  $sel.Select(); Start-Sleep -Milliseconds 250
  try { $win.SetFocus() } catch { }
  [System.Windows.Forms.SendKeys]::SendWait('^w')
  # an unsaved scratch tab asks to save: decline
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 250
    $b = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.PropertyCondition]::new($AE::NameProperty, "Don't save"))
    if ($b) { $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return }
    try { [void]$el.Current.Name } catch { return }   # the tab is gone without a prompt
  }
}

# R81 (v0.11.2): start an app in THIS session (the owner's) and find its new window. Fixed text, no generated script. Never
# -Verb RunAs: a built-in is one bare .exe name from the Windows folder, an installed app is one Start
# menu AppID handed to explorer.exe (shell:AppsFolder\<AppID>). Trellis (launch.ts) has already refused shells and system tools;
# the same names are refused here again so a bad request cannot get around it.
$script:launchRefused = @('cmd', 'powershell', 'pwsh', 'wt', 'wscript', 'cscript', 'mshta', 'regedit', 'reg', 'rundll32', 'msiexec', 'mmc', 'taskmgr', 'control', 'powershell_ise', 'conhost', 'bash', 'wsl')
# v1.4.0 cu23 (docs/v1.4.0/cu20-desktop-open-close-diagnose.md Evidence B5): allowed built-ins (must match launch.ts BUILTINS).
# Only these are looked up in %LOCALAPPDATA%\Microsoft\WindowsApps; a non-empty value is the Store app id fallback.
$script:launchBuiltins = @{
  'notepad.exe'      = ''
  'calc.exe'         = ''
  'mspaint.exe'      = 'Microsoft.Paint_8wekyb3d8bbwe!App'
  'explorer.exe'     = ''
  'charmap.exe'      = ''
  'snippingtool.exe' = ''
}
function LaunchRefused([string]$leaf) {
  $b = ([System.IO.Path]::GetFileNameWithoutExtension($leaf)).ToLowerInvariant()
  ($script:launchRefused -contains $b) -or ($leaf -match '(?i)\.(bat|cmd|ps1|vbs|js|msi)$')
}
# R98: one argument as the Windows command line wants it (quoted when it has a space or quote; backslashes before a quote doubled)
function ArgQuote([string]$a) {
  if ($a -ne '' -and $a -notmatch '[\s"]') { return $a }
  '"' + ([regex]::Replace($a, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
function ParentOf([int]$id) { try { [int](Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop).ParentProcessId } catch { 0 } }
function WindowSet { $h = @{}; foreach ($w in (TopWindows)) { try { if ($w.Current.Name) { $h[[string]$w.Current.NativeWindowHandle] = $w } } catch { } }; $h }
# v1.4.0 cu22 (docs/v1.4.0/cu0-computer-use-design.md section 13; why: docs/v1.4.0/cu20-desktop-open-close-diagnose.md B3, B4). A
# one-copy app (Google Earth, Excel) makes no new window on a second start: its window that is already open is the answer, flagged
# reused. A window is the app's own only when its program file is the started one and it runs as the same Windows user; anything
# that cannot be read (an administrator's program, another user's) counts as not the app's own.
function ProgramOf([int]$id) { try { [string](Get-Process -Id $id -ErrorAction Stop).Path } catch { '' } }
function OwnerSid([int]$id) { try { [string](Invoke-CimMethod -InputObject (Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop) -MethodName GetOwnerSid -ErrorAction Stop).Sid } catch { '' } }
# The program file a Start menu entry starts. Empty for a Store app, and for an entry that passes arguments (a web app, a Java app:
# one program file, many apps), so those are never reused.
function StartMenuProgram([string]$appId) {
  try {
    $it = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').ParseName($appId)
    if ($it.ExtendedProperty('System.Link.Arguments')) { return '' }
    [string]$it.ExtendedProperty('System.Link.TargetParsingPath')
  } catch { '' }
}
# v1.4.0 cu29 (why: docs/v1.4.0/cu28-open-app-names-diagnose.md B1, V1-V3): the apps list. Windows' own list (Get-StartApps) in
# the owner's session can be stale: on Ryzen it kept the uninstalled Blender 3.5 and missed the installed 5.3. So an entry whose
# program file is gone is dropped, and the Start menu shortcut files (per-user and common, read from disk, not through the shell's
# list) and the App Paths keys add what Windows' list misses; their AppID is the program's full path, which launch.ts starts as a
# program. Known folders an AppID starts with (FOLDERID_* of knownfolders.h), by environment variable; any other is not read.
$script:knownFolders = @{
  '{6D809377-6AF0-444B-8957-A3773F02200E}' = 'ProgramW6432'            # ProgramFilesX64
  '{905E63B6-C1BF-494E-B29C-65B732D3D21A}' = 'ProgramFiles'
  '{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}' = 'ProgramFiles(x86)'
  '{F38BF404-1D43-42F2-9305-67DE0B28FC23}' = 'SystemRoot'              # Windows
  '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}' = 'SystemRoot\System32'     # System
  '{D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27}' = 'SystemRoot\SysWOW64'     # SystemX86
  '{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}' = 'LOCALAPPDATA'
  '{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}' = 'APPDATA'                 # RoamingAppData
  '{5CD7AEE2-2219-4A67-B85D-6C9CE15660CB}' = 'LOCALAPPDATA\Programs'   # UserProgramFiles
}
# The program file an AppID names, read from the AppID alone: a full path, or a known folder and the rest. '' when it names none
# (a Store app, a folder not in the table): such an entry is kept, as before.
function AppIdProgram([string]$appId) {
  if ($appId -notmatch '(?i)\.exe$') { return '' }
  if ($appId -match '^[A-Za-z]:\\') { return $appId }
  if ($appId -notmatch '^(\{[0-9A-Fa-f-]{36}\})\\(.+)$') { return '' }
  $rest = $Matches[2]; $known = [string]$script:knownFolders[$Matches[1]]
  if (-not $known) { return '' }
  $parts = $known -split '\\', 2
  $root = [string][Environment]::GetEnvironmentVariable($parts[0])
  if (-not $root -and $parts[0] -eq 'ProgramW6432') { $root = [string]$env:ProgramFiles }
  if (-not $root) { return '' }
  if ($parts.Count -gt 1) { $root = $root.TrimEnd('\') + '\' + $parts[1] }
  $root.TrimEnd('\') + '\' + $rest
}
# A full program path on a drive, ending in .exe, that is on the disk
function IsProgramFile([string]$path) { ($path -match '(?i)^[A-Za-z]:\\.+\.exe$') -and (Test-Path -LiteralPath $path -PathType Leaf) }
# The Start menu shortcut files: name = the file's name, appId = the program it starts. A shortcut that passes arguments (a web
# app: one browser, many apps) or whose program is not on the disk is left out.
function ShortcutApps {
  $sh = $null; try { $sh = New-Object -ComObject WScript.Shell } catch { return }
  foreach ($root in @($env:APPDATA, $env:ProgramData)) {
    if (-not $root) { continue }
    $dir = $root.TrimEnd('\') + '\Microsoft\Windows\Start Menu\Programs'
    foreach ($f in @(Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -Recurse -File -ErrorAction SilentlyContinue)) {
      if (-not $f) { continue }
      $l = $null; try { $l = $sh.CreateShortcut([string]$f.FullName) } catch { continue }
      $t = [string]$l.TargetPath
      if ($l.Arguments -or -not (IsProgramFile $t)) { continue }
      [ordered]@{ name = [System.IO.Path]::GetFileNameWithoutExtension([string]$f.Name); appId = $t }
    }
  }
}
# The App Paths keys (what Win+R starts by exe name: excel.exe), the owner's own first: name = the exe name, appId = its program
function AppPathsApps {
  foreach ($hive in 'HKCU', 'HKLM') {
    foreach ($k in @(Get-ChildItem -LiteralPath "${hive}:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths" -ErrorAction SilentlyContinue)) {
      if (-not $k) { continue }
      $n = [string]$k.PSChildName
      if ($n -notmatch '(?i)^[^\\/:]+\.exe$') { continue }
      $t = ''; try { $t = [Environment]::ExpandEnvironmentVariables(([string]$k.GetValue('')).Trim().Trim('"')) } catch { continue }
      if (IsProgramFile $t) { [ordered]@{ name = $n.ToLowerInvariant(); appId = $t } }
    }
  }
}
# The `apps` answer: Windows' list without the entries whose program is gone, then the shortcut files and App Paths entries whose
# name it does not have yet (the first of a name wins).
function StartAppsList {
  $out = [System.Collections.ArrayList]::new(); $names = @{}
  foreach ($a in @(Get-StartApps | Sort-Object Name)) {
    if (-not $a) { continue }
    $id = [string]$a.AppID; $prog = AppIdProgram $id
    if ($prog -and -not (Test-Path -LiteralPath $prog -PathType Leaf)) { continue }   # its program is gone (cu28: Blender 3.5)
    $names[([string]$a.Name).ToLowerInvariant()] = $true
    [void]$out.Add([ordered]@{ name = [string]$a.Name; appId = $id })
  }
  foreach ($a in @(@(ShortcutApps) + @(AppPathsApps))) {
    if (-not $a -or $names.ContainsKey($a.name.ToLowerInvariant())) { continue }
    $names[$a.name.ToLowerInvariant()] = $true
    [void]$out.Add($a)
  }
  $out.ToArray()
}
# cu29 (cu28 B2, D1, B6): after a Start menu start, a new window of Windows' own shell ("Problem with Shortcut", a File Explorer
# window) is what Windows showed instead of the app. Said to the owner in its own words; Kheira never answers it.
function ShellSaid($w) {
  $t = [string]$w.Current.Name; $words = ''
  try { $words = ([string](WindowWords $w)).Trim() } catch { }
  if ($words.Length -gt 400) { $words = $words.Substring(0, 400) + '...' }
  $s = "it showed its own window `"$t`" instead"
  if (-not $words) { return "$s." }
  if ($words -notmatch '[.?!]$') { $words += '.' }
  "${s}: $words"
}
# Office shows 'Opening - Excel' for a few seconds and then closes it: never the answer
function IsStartupWindow($w) { $w.Current.Name -match '^Opening - [^-]+$' }
# The app's window that was open before this start, the front one first (Windows lists windows from front to back)
function OpenWindowOf([string]$program, $before, [string]$me) {
  if (-not $program) { return $null }
  $folders = [System.IO.Path]::GetFileName($program) -eq 'explorer.exe'   # explorer.exe is also the desktop and the taskbar
  foreach ($w in (TopWindows)) {
    try {
      $c = $w.Current
      if (-not $c.Name -or -not $before.ContainsKey([string]$c.NativeWindowHandle) -or (IsStartupWindow $w)) { continue }
      if ((ProgramOf $c.ProcessId) -ne $program -or ($folders -and $c.ClassName -ne 'CabinetWClass')) { continue }
      if ($me -and (OwnerSid $c.ProcessId) -eq $me) { return $w }
    } catch { }   # it closed while we looked
  }
  $null
}
function LaunchApp($p) {
  $exe = [string]$p.exe; $appId = [string]$p.appId; $hint = ([string]$p.title).ToLowerInvariant(); $proc = $null; $base = ''; $program = ''; $viaShell = $false
  $before = WindowSet
  if ($exe -match '^(?:[A-Za-z]:[\\/]|\\\\)') {
    # R98: a full program path with arguments (a command line). Shells and system tools are refused by file name; never elevated.
    if ($exe -match '[<>|*?"]' -or $exe -match '(^|[\\/])\.\.([\\/]|$)') { UiaErr 'uia_not_supported' 'that program path has characters Kheira does not pass on' }
    if ($exe -notmatch '(?i)\.exe$') { UiaErr 'uia_not_supported' 'a program to start must be a .exe file' }
    if (LaunchRefused ([System.IO.Path]::GetFileName($exe))) { UiaErr 'uia_not_supported' ('Kheira does not start ' + [System.IO.Path]::GetFileName($exe) + ': shells and system tools are not allowed') }
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { UiaErr 'uia_failed' "$exe is not on this machine" }
    $line = (@(foreach ($a in @($p.args)) { ArgQuote ([string]$a) }) -join ' ')
    $base = [System.IO.Path]::GetFileNameWithoutExtension($exe).ToLowerInvariant()
    if (-not $line) { $program = [System.IO.Path]::GetFullPath($exe) }   # with arguments (a web address for the browser) the owner's open window is never taken
    $proc = if ($line) { Start-Process -FilePath $exe -ArgumentList $line -PassThru } else { Start-Process -FilePath $exe -PassThru }
  } elseif ($exe) {
    if ($exe -notmatch '^[A-Za-z0-9_.-]{1,40}\.exe$') { UiaErr 'uia_not_supported' 'a built-in app is started by its plain file name' }
    if (LaunchRefused $exe) { UiaErr 'uia_not_supported' "Kheira does not start ${exe}: shells and system tools are not allowed" }
    $path = Join-Path (Join-Path $env:SystemRoot 'System32') $exe
    $found = Test-Path -LiteralPath $path
    if (-not $found) {
      $path = Join-Path $env:SystemRoot $exe
      $found = Test-Path -LiteralPath $path
    }
    $key = $exe.ToLowerInvariant()
    $storeId = ''
    if (-not $found -and $script:launchBuiltins.ContainsKey($key)) {
      if ($env:LOCALAPPDATA) {
        $alias = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'Microsoft') 'WindowsApps') $exe
        if (Test-Path -LiteralPath $alias -PathType Leaf) { $path = $alias; $found = $true }
      }
      if (-not $found) { $storeId = [string]$script:launchBuiltins[$key] }
    }
    $base = [System.IO.Path]::GetFileNameWithoutExtension($exe).ToLowerInvariant()
    if ($found) {
      $program = $path
      $proc = Start-Process -FilePath $path -PassThru
    } elseif ($storeId) {
      $program = StartMenuProgram $storeId; $viaShell = $true
      & (Join-Path $env:SystemRoot 'explorer.exe') ('shell:AppsFolder\' + $storeId)
    } else {
      UiaErr 'uia_failed' "$exe is not on this machine"
    }
  } elseif ($appId) {
    if ($appId -notmatch '^[A-Za-z0-9_.!{}()\\/:+&, -]{1,260}$') { UiaErr 'uia_not_supported' 'that Start menu id has characters Kheira does not pass on' }
    if (LaunchRefused ($appId -replace '^.*[\\/!]', '')) { UiaErr 'uia_not_supported' 'Kheira does not start that app: shells and system tools are not allowed' }
    # cu29 (cu28 V1, D1): an entry whose program is gone starts nothing in Windows but a "Problem with Shortcut" question
    $listed = AppIdProgram $appId
    if ($listed -and -not (Test-Path -LiteralPath $listed -PathType Leaf)) { UiaErr 'uia_failed' "$(if ($p.title) { [string]$p.title } else { 'that app' }) is not installed on this machine: its Start menu entry points at $listed, which is gone" }
    $program = StartMenuProgram $appId; $viaShell = $true
    & (Join-Path $env:SystemRoot 'explorer.exe') ('shell:AppsFolder\' + $appId)
  } else { UiaErr 'uia_failed' 'launch needs an exe or an appId' }
  $me = OwnerSid $PID; $sids = @{}
  $running = $null -ne (OpenWindowOf $program $before $me)   # the app was open already: a title alone is then not enough
  $begin = [DateTime]::UtcNow; $starting = 0; $held = ''; $heldAt = 0.0; $bestKey = ''; $shellSays = ''
  while ($true) {
    Start-Sleep -Milliseconds 300
    $t = ([DateTime]::UtcNow - $begin).TotalSeconds
    $now = WindowSet; $best = $null; $rank = 99; $startup = $false
    foreach ($k in $now.Keys) {
      if ($before.ContainsKey($k)) { continue }
      try { $c = $now[$k].Current; $id = $c.ProcessId; $title = $c.Name.ToLowerInvariant(); $cls = $c.ClassName } catch { continue }   # it closed while we looked
      $r = 9; $file = ProgramOf $id
      if ($viaShell -and -not $shellSays -and $file -and [System.IO.Path]::GetFileName($file) -eq 'explorer.exe') { $shellSays = ShellSaid $now[$k] }
      # a UWP app (Calculator) is shown by ApplicationFrameHost, so its pid is not the started one: the title decides
      if ($proc -and $id -eq $proc.Id) { $r = 0 }
      elseif ($starting -and $id -eq $starting) { $r = 0 }   # the program whose start-up window we saw
      elseif ($program -and $file -eq $program) { $r = 0 }
      elseif ($proc -and $base -and (ParentOf $id) -eq $proc.Id) { $r = 1 }   # R98: msedge_proxy.exe hands off to msedge.exe, a child, and exits
      elseif ($running -or $starting) { continue }   # cu22: another program's window, whatever its title says
      elseif ($hint -and $title.Contains($hint)) { $r = 1 }
      elseif ($base) { $pn = ''; try { $pn = (Get-Process -Id $id -ErrorAction Stop).ProcessName.ToLowerInvariant() } catch { }; if ($pn -eq $base) { $r = 2 } elseif ($base -eq 'explorer' -and $cls -eq 'CabinetWClass') { $r = 2 } }
      if ($r -eq 9 -or $r -gt $rank -or ($r -eq $rank -and $k -ne $held)) { continue }   # two that fit alike: stay with the one we are watching
      if (-not $sids.ContainsKey($id)) { $sids[$id] = OwnerSid $id }
      # cu22: never another Windows user's window. An owner that cannot be read is accepted only for the process we started and
      # for a program Windows tells us runs as administrator (the owner's own yes on the screen)
      if ($me -and $sids[$id] -ne $me -and -not ($proc -and $id -eq $proc.Id) -and ($sids[$id] -or [TrellisUiaNative]::Elevated($id) -ne 1)) { continue }
      if (IsStartupWindow $now[$k]) { $startup = $true; $starting = $id; continue }
      $rank = $r; $best = $now[$k]; $bestKey = $k
    }
    if ($best) {
      # cu22: the answer is a window that stays; one that closes at once was a start-up picture, and the search goes on
      if ($bestKey -ne $held) { $held = $bestKey; $heldAt = $t }
      if ($t - $heldAt -ge 1.2 -or $t -ge 20) { try { return (WinInfo $best) } catch { $held = '' } }
    } else {
      $held = ''
      if ($running -and -not $startup -and $t -ge 6) {
        $w = OpenWindowOf $program $before $me
        if ($w) { $i = WinInfo $w; $i['reused'] = $true; return $i }
        $running = $false
      }
    }
    # 20 s at most while something of the app is showing: the overlord stops waiting for the whole answer at 30 s
    if ($t -ge 20 -or ($t -ge 15 -and -not $best -and -not $startup)) { break }
  }
  if ($startup) { UiaErr 'uia_no_window' 'the app is still starting: only its start-up window showed in 20 s. Open it again in a moment' }
  # cu29 (cu28 V5): say what Windows showed instead; the elevated wording only when Windows says the started program is elevated
  if ($shellSays) { UiaErr 'uia_no_window' "Windows did not open $(if ($p.title) { [string]$p.title } else { 'the app' }): $shellSays Kheira answered nothing; that window is still on the screen for you." }
  if ($proc -and [TrellisUiaNative]::Elevated($proc.Id) -eq 1) { UiaErr 'uia_no_window' 'started, but no window appeared in 15 s (Windows says it runs with administrator rights; it may be asking you on the screen)' }
  UiaErr 'uia_no_window' 'started, but no window appeared in 15 s'
}

# v1.4.0 cu24 (why: docs/v1.4.0/cu20-desktop-open-close-diagnose.md B6; the route is cu25): close one window the way its X does,
# with WindowPattern.Close. Kheira never answers what the app then asks: a save question is reported (asks_to_save) and the window
# stays. What Kheira does not start it does not close either; closeRefusedToo are the programs a shell's window belongs to in
# Windows Terminal. Same lists and texts as closeRefusal in helper.ts. Whether Kheira opened the window is the caller's to check.
$script:closeRefusedToo = @('windowsterminal', 'openconsole')
function CloseRefused([string]$name) { (LaunchRefused "$name.exe") -or ($script:closeRefusedToo -contains $name.ToLowerInvariant()) }
# The window with this handle (and this program id, when given) that is on the screen now, else nothing
function WindowNow([string]$handle, [int]$id) {
  foreach ($w in (TopWindows)) { try { if ([string]$w.Current.NativeWindowHandle -eq $handle -and (-not $id -or $w.Current.ProcessId -eq $id)) { return $w } } catch { } }   # it closed while we looked
}
# The window waits for a dialog of its app
function Blocked($w) {
  try { $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Current.WindowInteractionState -eq [System.Windows.Automation.WindowInteractionState]::BlockedByModalWindow } catch { $false }
}
# A save question: a "Don't save" button in the window itself (Notepad), or a modal dialog that speaks of saving, under the window
# (Excel) or in a window of its own of the same app. One that was up before the close counts only when this window waits for it
# (else it is another window's question). Only looks. English texts.
function AsksToSave($w, $before, [int]$id) {
  $scope = [System.Windows.Automation.TreeScope]; $any = [System.Windows.Automation.Condition]::TrueCondition
  $dialogs = @()
  try {
    foreach ($text in "Don't save", "Don$([char]0x2019)t save") {
      $name = [System.Windows.Automation.PropertyCondition]::new($AE::NameProperty, $text, [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
      $isButton = [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
      if ($w.FindFirst($scope::Descendants, [System.Windows.Automation.AndCondition]::new($isButton, $name))) { return $true }
    }
    $dialogs = @($w.FindAll($scope::Children, [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)))
  } catch { }   # the window is closing under us: the next look sees it gone
  $waits = Blocked $w
  foreach ($t in (TopWindows)) { try { if ($t.Current.ProcessId -eq $id -and ($waits -or -not $before.ContainsKey([string]$t.Current.NativeWindowHandle))) { $dialogs += $t } } catch { } }
  foreach ($d in $dialogs) {
    try {
      if (-not $d.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Current.IsModal) { continue }
      foreach ($x in @($d) + @($d.FindAll($scope::Descendants, $any))) { if ($x.Current.Name -match '\b(un)?sav(e|ed|ing)\b') { return $true } }
    } catch { }
  }
  $false
}
function CloseWindow($p) {
  $handle = [string]$p.handle; $id = [int]$p.pid
  if ($handle -notmatch '^-?[1-9]\d*$' -or $id -le 0) { UiaErr 'uia_not_supported' 'closing a window needs its handle and its program id' }
  $gone = [ordered]@{ state = 'already_closed' }
  $w = WindowNow $handle 0
  if (-not $w) { return $gone }
  try { $i = WinInfo $w } catch { return $gone }
  if ($i.pid -ne $id) { UiaErr 'uia_stale' "window $handle now belongs to another program; nothing was closed" }
  if (-not $i.process) { UiaErr 'uia_not_supported' 'Windows does not say which program that window belongs to; nothing was closed' }
  if (CloseRefused $i.process) { UiaErr 'uia_not_supported' "Kheira does not close $($i.process): shells and system tools are not allowed" }
  if ($i.process -eq 'explorer' -and $i.className -ne 'CabinetWClass') { UiaErr 'uia_not_supported' 'Kheira does not close the desktop or the taskbar' }
  if ((-not $script:selfElevated) -and ([TrellisUiaNative]::Elevated($id) -eq 1)) { UiaErr 'uia_elevated' 'app runs as administrator; Kheira cannot close it' }
  $wp = try { $w.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern) } catch { $null }
  if (-not $wp) { UiaErr 'uia_not_supported' 'this window cannot be closed by another program; close it on the machine' }
  $before = WindowSet; $said = ''; $limit = 15
  # Close can fail because the window went away at once, or because the app is busy with its question: what is on the screen decides
  try { $wp.Close() } catch { $said = " (Windows said: $($_.Exception.GetBaseException().Message))"; $limit = 3 }
  $begin = [DateTime]::UtcNow
  while ($true) {
    $now = WindowNow $handle $id
    if (-not $now) { return [ordered]@{ state = 'closed' } }
    if (AsksToSave $now $before $id) { return [ordered]@{ state = 'asks_to_save' } }
    if (([DateTime]::UtcNow - $begin).TotalSeconds -ge $limit) { break }
    Start-Sleep -Milliseconds 250
  }
  if (Blocked $now) { UiaErr 'uia_failed' "the window is still open: the app asks something on the screen, and Kheira does not answer it$said" }
  UiaErr 'uia_failed' "the window is still open $limit s after Kheira asked it to close$said"
}

# R100a (v0.11.5): one JPEG of a window, for the canvas and for the agent. Read only: the window is never moved, restored or
# focused. PrintWindow with PW_RENDERFULLCONTENT (flag 2) paints Edge/Chromium and other GPU windows too; when it returns 0 the
# answer is the error 'this window cannot be pictured' (D62: there is no screen-copy fallback, it would show other windows). Scaled down to at most $maxW pixels wide, then encoded as JPEG.
function Shot([string]$handle, [int]$maxW, [int]$quality) {
  [void](FindWin $handle)
  $h = [IntPtr][int64]$handle
  if (-not [TrellisUiaShotNative]::IsWindow($h)) { UiaErr 'uia_no_window' "window $handle is gone" }
  if ([TrellisUiaShotNative]::IsIconic($h)) { UiaErr 'uia_failed' 'the window is minimised; restore it on the machine to see it' }
  $rc = New-Object 'TrellisUiaShotNative+RECT'
  if (-not [TrellisUiaShotNative]::GetWindowRect($h, [ref]$rc)) { UiaErr 'uia_failed' 'could not read the window size' }
  $w = $rc.Right - $rc.Left; $hh = $rc.Bottom - $rc.Top
  if ($w -lt 8 -or $hh -lt 8 -or $w -gt 16384 -or $hh -gt 16384) { UiaErr 'uia_failed' "the window has no usable size ($w x $hh)" }
  if ($maxW -lt 64) { $maxW = 64 }; if ($maxW -gt 2560) { $maxW = 2560 }
  if ($quality -lt 5) { $quality = 5 }; if ($quality -gt 95) { $quality = 95 }
  $full = New-Object System.Drawing.Bitmap($w, $hh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $g = [System.Drawing.Graphics]::FromImage($full)
    try {
      $dc = $g.GetHdc(); $ok = $false
      try { $ok = [TrellisUiaShotNative]::PrintWindow($h, $dc, 2) } finally { $g.ReleaseHdc($dc) }
      # D62 (privacy): never copy the screen. Whatever is on top of that spot belongs to the owner and is another window.
      if (-not $ok) { UiaErr 'uia_failed' 'this window cannot be pictured' }
    } finally { $g.Dispose() }
    $tw = [Math]::Min($w, $maxW); $th = [int][Math]::Max(1, [Math]::Round($hh * $tw / $w))
    $out = New-Object System.Drawing.Bitmap($tw, $th, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
      $g2 = [System.Drawing.Graphics]::FromImage($out)
      try { $g2.Clear([System.Drawing.Color]::White); $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $g2.DrawImage($full, 0, 0, $tw, $th) } finally { $g2.Dispose() }
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
      $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)
      $ms = New-Object System.IO.MemoryStream
      try { $out.Save($ms, $codec, $ep); return [ordered]@{ jpeg = [Convert]::ToBase64String($ms.ToArray()); w = $tw; h = $th } } finally { $ms.Dispose() }
    } finally { $out.Dispose() }
  } finally { $full.Dispose() }
}

# v1.4.0 cu6a: one background input. A left click on an element uses its UIA pattern first (level 4: Invoke, Toggle,
# ExpandCollapse, SelectionItem; cu2 proved ExpandCollapse on Notepad's File menu); everything else is window messages posted
# to the child window under the point (level 3, TrellisUiaInput). Points are window pixels; an element is aimed at by the
# centre of its box. Codes: background_unavailable, uia_elevated, uia_no_window, uia_outside_window, uia_stale.
function ElemCentre([string]$handle, [string]$rid) {
  $r = (Elem $handle $rid).Current.BoundingRectangle
  if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { UiaErr 'uia_outside_window' 'the element has no place on the screen (hidden or scrolled away)' }
  @{ x = [int][Math]::Floor($r.X + $r.Width / 2); y = [int][Math]::Floor($r.Y + $r.Height / 2) }
}
# cu45: the app's window an element sits in: a dialog's controls are in the tree of the window that owns it. Throws for a Windows
# security prompt or an administrator's window. An element whose window is not the app's by its owner stays with $top, as before.
function WindowOfElem($top, $el) {
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  for ($i = 0; $i -lt 32 -and $el; $i++) {
    $h = 0; try { $h = [int64]$el.Current.NativeWindowHandle } catch { break }
    if ($h) { return [TrellisUiaFront]::WindowOf([IntPtr]$h, $top) }
    $el = try { $walker.GetParent($el) } catch { $null }
  }
  $top
}
function HitOf($top, [string]$handle, $at) {
  if (-not $at) { UiaErr 'uia_outside_window' 'no point given' }
  if ($at.runtimeId) {
    $rid = [string]$at.runtimeId; $w = WindowOfElem $top (Elem $handle $rid); $c = ElemCentre $handle $rid
    return [TrellisUiaInput]::AtScreen($w, $c.x, $c.y)
  }
  $hit = [TrellisUiaInput]::At($top, [int]$at.x, [int]$at.y)
  $w = [TrellisUiaFront]::WindowAt($top, $hit.ScreenX, $hit.ScreenY)
  if ($w -ne $top) { return [TrellisUiaInput]::AtScreen($w, $hit.ScreenX, $hit.ScreenY) }
  $hit
}
# cu45: background typing into a box whose text can be read back is not called sent when the text did not arrive.
function BoxText($hit, $el) {
  $t = [TrellisUiaInput]::BoxText($hit.Child); if ($null -ne $t) { return $t }
  if (-not $el) { return $null }
  try { if (-not $el.Current.IsPassword -and (Patterns $el) -contains 'Value') { return [string](ReadOf $el 'Value') } } catch { }
  $null
}
function BackgroundType($hit, $el, [string]$text, [ref]$warning) {
  $was = BoxText $hit $el; $via = [TrellisUiaInput]::Type($hit, $text)
  if ($null -eq $was -or $was -ceq $text) { return $via }
  for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 75; if ((BoxText $hit $el) -cne $was) { return $via } }
  # a new line may have sent the text and emptied the box: not called failed, or the model would send it twice
  if ($text -match '[\r\n]') { $warning.Value = 'The box reads as it did before the typing: look again before you type it a second time.'; return $via }
  UiaErr 'background_unavailable' 'the text did not arrive: the box still reads as before, so it does not take typing in the background. Click the box with route foreground, then type with route foreground and no ref'
}
function PatternClick($el) {
  $pats = Patterns $el
  if ($pats -contains 'Invoke') { Act $el 'invoke' $null; return 'Invoke' }
  if ($pats -contains 'Toggle') { Act $el 'toggle' $null; return 'Toggle' }
  if ($pats -contains 'ExpandCollapse') {
    $ec = Pat $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern) 'ExpandCollapse'
    if ($ec.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $ec.Collapse() } else { $ec.Expand() }
    return 'ExpandCollapse'
  }
  if ($pats -contains 'SelectionItem') { Act $el 'select' $null; return 'SelectionItem' }
  $null
}
# Held input, both kinds: window messages posted down (TrellisUiaInput) and system keys/buttons sent down (TrellisUiaFront, cu6b).
function ReleaseHeld { [TrellisUiaInput]::ReleaseAll() + [TrellisUiaFront]::ReleaseAll() }
# cu6b: a locked screen (desktop_locked) or a UAC prompt (secure_desktop) stops an act or a picture before anything is sent.
function DesktopGate { [TrellisUiaFront]::Gate() }
# cu6b, level 1: system input (SendInput) to the window, which InputAct has just brought to the front. Points are screen points
# (an element's centre, or window pixels checked inside the window by TrellisUiaInput.At); typing goes to the focused control.
# cu41: refuse type/key without a point or ref when the focused control is a password field.
# Two answers count: FocusedElement inside $top, or the focused window of $top's thread ($fallbackHwnd) when its own element
# has keyboard focus and is not a container. A password box is refused even without keyboard focus. Anything else returns the
# warning and typing goes on as before. Not seen on a real desktop: a window behind another may report no keyboard focus.
function FocusPasswordCheck($top, $fallbackHwnd) {
  $unread = 'Kheira could not read which box had the focus, so this was sent without the password-box check.'
  $refused = 'a password field is never written by an agent; the owner types it'
  if ([TrellisUiaInput]::IsPasswordBox($fallbackHwnd)) { UiaErr 'uia_not_supported' $refused }   # cu45: a classic box, which UI Automation may show as a plain Pane
  $el = $null
  try {
    $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($fe) {
      $fh = [int64]$fe.Current.NativeWindowHandle
      if ($fh -ne 0 -and ($fh -eq $top.ToInt64() -or [TrellisUiaInput]::IsChild($top, [IntPtr]$fh))) { $el = $fe }
      elseif ($fh -eq 0) {
        $tw = $fe
        for ($i = 0; $i -lt 32 -and $tw; $i++) {
          $th = 0; try { $th = [int64]$tw.Current.NativeWindowHandle } catch { break }
          if ($th -eq $top.ToInt64()) { $el = $fe; break }
          if ($th -ne 0 -and [TrellisUiaInput]::IsChild($top, [IntPtr]$th)) { $el = $fe; break }
          try { $tw = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($tw) } catch { break }
        }
      }
    }
  } catch { }
  if (-not $el -and $fallbackHwnd -and $fallbackHwnd -ne [IntPtr]::Zero -and $fallbackHwnd -ne $top) {
    try {
      $cand = [System.Windows.Automation.AutomationElement]::FromHandle($fallbackHwnd)
      if ($cand) {
        if ([bool]$cand.Current.IsPassword) { $el = $cand }
        elseif ([bool]$cand.Current.HasKeyboardFocus) {
          $ct = $cand.Current.ControlType
          $isContainer = ($ct -eq [System.Windows.Automation.ControlType]::Window -or $ct -eq [System.Windows.Automation.ControlType]::Pane -or $ct -eq [System.Windows.Automation.ControlType]::Group -or $ct -eq [System.Windows.Automation.ControlType]::Custom -or $ct -eq [System.Windows.Automation.ControlType]::Document)
          if (-not $isContainer) { $el = $cand }
        }
      }
    } catch { }
  }
  if (-not $el) { return $unread }
  $pw = $false
  try { $pw = [bool]$el.Current.IsPassword } catch { return $unread }
  if ($pw) { UiaErr 'uia_not_supported' $refused }
  return $null
}
function SystemInput($top, [string]$handle, $p, [ref]$focusWarning) {
  $verb = [string]$p.verb
  if ($verb -eq 'click') {
    $b = [string]$p.button; if ($b -ne 'right') { $b = 'left' }; $n = [int]$p.count; if ($n -ne 2) { $n = 1 }
    $h = HitOf $top $handle $p.at; return [TrellisUiaFront]::Click($top, $h.ScreenX, $h.ScreenY, $b, $n)
  }
  if ($verb -eq 'drag') { $a = HitOf $top $handle $p.at; $z = HitOf $top $handle $p.to; return [TrellisUiaFront]::Drag($top, $a.ScreenX, $a.ScreenY, $z.ScreenX, $z.ScreenY, 12, 15) }
  if ($verb -eq 'scroll') {
    $dy = [int]$p.dy; $dx = [int]$p.dx
    if (($dy -eq 0 -and $dx -eq 0) -or [Math]::Abs($dy) -gt 20 -or [Math]::Abs($dx) -gt 20) { UiaErr 'uia_not_supported' 'scroll by whole wheel notches, 1 to 20 each way' }
    $h = HitOf $top $handle $p.at; return [TrellisUiaFront]::Scroll($top, $h.ScreenX, $h.ScreenY, $dy, $dx)
  }
  if ($verb -eq 'type' -or $verb -eq 'key') { if ($p.at) { UiaErr 'uia_not_supported' 'system typing goes to the control that has the focus; click the spot first' } }
  $w = [TrellisUiaFront]::Acting($top)   # cu45: the keys go to the app's open dialog, else to its window
  if ($verb -eq 'type') {
    $t = [string]$p.text; if (-not $t -or $t.Length -gt 4000) { UiaErr 'uia_not_supported' 'there is no text to type, or more than 4000 characters' }
    $focusWarning.Value = FocusPasswordCheck $w ([TrellisUiaInput]::Focus($w).Child)
    return [TrellisUiaFront]::Type($top, $t)
  }
  if ($verb -eq 'key') {
    $vk = [int]$p.key.vk; $mods = [int[]]@(@($p.key.mods) | Where-Object { $null -ne $_ } | ForEach-Object { [int]$_ })
    if ($vk -lt 1 -or $vk -gt 254 -or @($mods | Where-Object { @(0x10, 0x11, 0x12) -notcontains $_ }).Count) { UiaErr 'uia_not_supported' 'that key is not one Kheira sends' }
    $focusWarning.Value = FocusPasswordCheck $w ([TrellisUiaInput]::Focus($w).Child)
    return [TrellisUiaFront]::Key($top, $mods, $vk)
  }
  UiaErr 'uia_not_supported' "unknown input $verb"
}
function InputAct($p) {
  DesktopGate
  $handle = [string]$p.handle; $win = FindWin $handle; $top = [IntPtr][int64]$handle
  # UIPI: a non-elevated helper cannot post to an elevated app (Windows drops it silently or refuses with error 5)
  if ((-not $script:selfElevated) -and ([TrellisUiaNative]::Elevated([int]$win.Current.ProcessId) -eq 1)) { UiaErr 'uia_elevated' 'app runs as administrator; Kheira cannot drive it' }
  [void][TrellisUiaFront]::WindowOf($top, $top)   # cu45: a Windows security prompt is refused here
  # cu6b: the background (no route field) is the default; the front and SendInput only when the request asks (owner's yes: cu8)
  $fgRoute = ([string]$p.route -eq 'foreground'); $sys = ($p.system -eq $true)
  if ($p.route -and -not $fgRoute -and [string]$p.route -ne 'background') { UiaErr 'uia_not_supported' "unknown input route $($p.route)" }
  if ($sys -and -not $fgRoute) { UiaErr 'uia_not_supported' 'system keyboard and mouse input (level 1) is only sent with route foreground' }
  $fg = [TrellisUiaInput]::Foreground(); $verb = [string]$p.verb; $route = 'window_message'; $via = $null; $hit = $null; $front = $false; $focusWarning = $null
  try {
    if ($fgRoute) { [TrellisUiaFront]::Quiet(1000); [TrellisUiaFront]::Front($top); $front = $true }
    if ($sys) { $via = SystemInput $top $handle $p ([ref]$focusWarning); $route = 'system_input' }
    if ((-not $via) -and $verb -eq 'click' -and $p.at -and $p.at.runtimeId -and [string]$p.button -eq 'left' -and [int]$p.count -eq 1) {
      $el = Elem $handle ([string]$p.at.runtimeId); [void](WindowOfElem $top $el); $via = PatternClick $el; if ($via) { $route = 'uia_pattern' }
    }
    if (-not $via) {
      # TrellisUiaInput.Check answers background_unavailable for a UWP frame, a WinUI island, Earth's 3D view and a window that does not answer
      if ($verb -eq 'click') {
        $b = [string]$p.button; if ($b -ne 'right') { $b = 'left' }; $n = [int]$p.count; if ($n -ne 2) { $n = 1 }
        $hit = HitOf $top $handle $p.at; [TrellisUiaInput]::Check($hit); $via = [TrellisUiaInput]::Click($hit, $b, $n)
      } elseif ($verb -eq 'drag') {
        $hit = HitOf $top $handle $p.at; $to = HitOf $top $handle $p.to; [TrellisUiaInput]::Check($hit); $via = [TrellisUiaInput]::Drag($hit, $to, 12, 15)
      } elseif ($verb -eq 'scroll') {
        $dy = [int]$p.dy; $dx = [int]$p.dx
        if (($dy -eq 0 -and $dx -eq 0) -or [Math]::Abs($dy) -gt 20 -or [Math]::Abs($dx) -gt 20) { UiaErr 'uia_not_supported' 'scroll by whole wheel notches, 1 to 20 each way' }
        $hit = HitOf $top $handle $p.at; [TrellisUiaInput]::Check($hit); $via = [TrellisUiaInput]::Scroll($hit, $dy, $dx)
      } elseif ($verb -eq 'type') {
        $t = [string]$p.text; if (-not $t -or $t.Length -gt 4000) { UiaErr 'uia_not_supported' 'there is no text to type, or more than 4000 characters' }
        $hit = if ($p.at) { HitOf $top $handle $p.at } else { [TrellisUiaInput]::Focus([TrellisUiaFront]::Acting($top)) }
        if (-not $p.at) { $focusWarning = FocusPasswordCheck $hit.Top $hit.Child }
        $el = if ($p.at -and $p.at.runtimeId) { Elem $handle ([string]$p.at.runtimeId) } else { $null }
        [TrellisUiaInput]::Check($hit); $via = BackgroundType $hit $el $t ([ref]$focusWarning)
      } elseif ($verb -eq 'key') {
        $vk = [int]$p.key.vk; $mods = [int[]]@(@($p.key.mods) | Where-Object { $null -ne $_ } | ForEach-Object { [int]$_ })
        if ($vk -lt 1 -or $vk -gt 254 -or @($mods | Where-Object { @(0x10, 0x11, 0x12) -notcontains $_ }).Count) { UiaErr 'uia_not_supported' 'that key is not one Kheira sends' }
        $hit = if ($p.at) { HitOf $top $handle $p.at } else { [TrellisUiaInput]::Focus([TrellisUiaFront]::Acting($top)) }
        if (-not $p.at) { $focusWarning = FocusPasswordCheck $hit.Top $hit.Child }
        [TrellisUiaInput]::Check($hit); $via = [TrellisUiaInput]::Key($hit, $mods, $vk)
      } else { UiaErr 'uia_not_supported' "unknown input $verb" }
    }
    $r = [ordered]@{ delivered = $true; route = $route; via = $via }
    if ($hit) { $r['child'] = $hit.Cls }
    if ($focusWarning) { $r['focusWarning'] = $focusWarning }
    $r['focusChanged'] = ([TrellisUiaInput]::Foreground() -ne $fg)
    $r['front'] = $front
    return $r
  } finally { [void](ReleaseHeld) }
}

function Handle($req) {
  $p = $req.p
  switch ($req.m) {
    'ping' { return [ordered]@{ pid = $PID; session = (Get-Process -Id $PID).SessionId; user = $env:USERNAME; elevated = ([TrellisUiaNative]::Elevated($PID) -eq 1); version = 1 } }
    'windows' { return ,@(WindowList) }   # a list also when it holds one window
    'snapshot' { $w = FindWin ([string]$p.handle); return Snap $w ([int]($(if ($p.maxNodes) { $p.maxNodes } else { 500 }))) ([int]($(if ($p.maxDepth) { $p.maxDepth } else { 24 }))) }
    'apps' { return ,@(StartAppsList) }
    'launch' { return (LaunchApp $p) }
    'desktop' { return [ordered]@{ name = [TrellisUiaFront]::InputDesktop(); state = [TrellisUiaFront]::DesktopState() } }
    'capture' { DesktopGate; return (Shot ([string]$p.handle) ([int]($(if ($p.maxW) { $p.maxW } else { 1280 }))) ([int]($(if ($p.quality) { $p.quality } else { 70 })))) }
    'isElevated' { $w = FindWin ([string]$p.handle); $e = [TrellisUiaNative]::Elevated([int]$w.Current.ProcessId); if ($e -eq -1) { return $null } else { return ($e -eq 1) } }
    'act' { DesktopGate; $el = Elem ([string]$p.handle) ([string]$p.runtimeId); [void](WindowOfElem ([IntPtr][int64]$p.handle) $el); Act $el ([string]$p.verb) $p.value; return $null }
    'read' { $el = Elem ([string]$p.handle) ([string]$p.runtimeId); return [string](ReadOf $el ([string]$p.what)) }
    'closeCreated' { DesktopGate; $w = FindWin ([string]$p.handle); $el = Elem ([string]$p.handle) ([string]$p.runtimeId); CloseCreated $w $el; return $null }
    'close' { DesktopGate; return (CloseWindow $p) }
    'recordStart' {
      if ($script:rec) { $script:rec.Stop() }
      $w = FindWin ([string]$p.handle); $script:rec = New-Object TrellisUiaRec; $script:recId = [string]$p.rec; $script:rec.Start($w); return $null
    }
    'recordStop' { if ($script:rec) { $script:rec.Stop(); $script:rec = $null; $script:recId = $null }; return $null }
    'input' { return (InputAct $p) }
    'release' { return (ReleaseHeld) }
    'quit' { $script:quit = $true; return $null }
    default { UiaErr 'uia_failed' "unknown method $($req.m)" }
  }
}

$client = New-Object System.Net.Sockets.TcpClient('127.0.0.1', $Port)
$stream = $client.GetStream()
$reader = New-Object System.IO.StreamReader($stream, (New-Object System.Text.UTF8Encoding($false)))
$writer = New-Object System.IO.StreamWriter($stream, (New-Object System.Text.UTF8Encoding($false))); $writer.AutoFlush = $true; $writer.NewLine = "`n"
function Send($obj) { $writer.WriteLine((ConvertTo-Json -InputObject $obj -Compress -Depth 12)) }
Send ([ordered]@{ hello = $true; token = $Token; pid = $PID; session = (Get-Process -Id $PID).SessionId; user = $env:USERNAME; elevated = ([TrellisUiaNative]::Elevated($PID) -eq 1) })
$script:quit = $false
$pending = $reader.ReadLineAsync()
try {
while (-not $script:quit) {
  if ($pending.Wait(100)) {
    $line = $pending.Result
    if ($null -eq $line) { break }
    $pending = $reader.ReadLineAsync()
    $id = $null
    try {
      $req = $line | ConvertFrom-Json; $id = $req.id
      $res = Handle $req
      Send ([ordered]@{ id = $id; ok = $true; r = $res })
    } catch {
      $code = 'uia_failed'; $ex = $_.Exception
      # a code thrown inside an Add-Type class (TrellisUiaInput) arrives wrapped in a MethodInvocationException: take the InnerException
      while (-not ($ex.Data -and $ex.Data['code']) -and $ex.InnerException -and ($ex -is [System.Management.Automation.MethodInvocationException] -or $ex -is [System.Reflection.TargetInvocationException])) { $ex = $ex.InnerException }
      if ($ex.Data -and $ex.Data['code']) { $code = [string]$ex.Data['code'] }
      elseif ($ex -is [System.Windows.Automation.ElementNotAvailableException] -or $ex.GetType().Name -eq 'ElementNotAvailableException') { $code = 'uia_stale' }
      elseif ($ex -is [System.InvalidOperationException]) { $code = 'uia_not_supported' }
      Send ([ordered]@{ id = $id; ok = $false; e = [ordered]@{ code = $code; message = $ex.Message } })
    }
  }
  if ($script:rec) { $s = $null; while ($script:rec.Q.TryDequeue([ref]$s)) { $writer.WriteLine('{"ev":' + $s + ',"rec":' + (ConvertTo-Json -InputObject $script:recId -Compress) + '}') } }
}
} finally {
  # held-input release when the helper stops: quit, Trellis closed the socket, or the loop died on an error
  [void](ReleaseHeld)
  if ($script:rec) { $script:rec.Stop() }
}
try { $client.Close() } catch { }
