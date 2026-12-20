# cu2 spike (card t_b8cb25af), scratch only: never merged into product code. Runs in the owner's session (one-off /IT task).
# P/Invoke for the four input routes of design section 4: L4 UIA pattern, L3 PostMessage to the child HWND under the point,
# L2 SetForegroundWindow, L1 SendInput. Plus the quiet-input check (GetLastInputInfo) and the input-desktop check.
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing,System.Windows.Forms
if (-not ('Cu2N' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public class Cu2N {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTU { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTU u; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError=true)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder buf, int len, out int needed);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint a, uint b, ref int c, uint d);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT p, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll", SetLastError=true)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  // Top-level windows of a process (also hidden/cloaked ones UIA's root list leaves out).
  public static string TopOfPid(uint pid) {
    var l = new List<string>();
    EnumWindows((h, x) => { if (PidOf(h) == pid) { RECT r; GetWindowRect(h, out r); l.Add(h.ToInt64() + ":" + ClassOf(h) + ":" + (IsWindowVisible(h) ? "vis" : "hid") + ":" + (r.Right - r.Left) + "x" + (r.Bottom - r.Top)); } return true; }, IntPtr.Zero);
    return string.Join(" | ", l);
  }
  public static long ParentOf(IntPtr h) { return GetParent(h).ToInt64(); }

  public static uint IdleMs() { var p = new LASTINPUTINFO(); p.cbSize = (uint)Marshal.SizeOf(p); GetLastInputInfo(ref p); return GetTickCount() - p.dwTime; }
  public static uint LastInputTick() { var p = new LASTINPUTINFO(); p.cbSize = (uint)Marshal.SizeOf(p); GetLastInputInfo(ref p); return p.dwTime; }
  // "Default" = the normal desktop; a locked screen or UAC prompt makes OpenInputDesktop fail (access denied) or name "Winlogon".
  public static string InputDesktopName() {
    IntPtr d = OpenInputDesktop(0, false, 0x0001 /*DESKTOP_READOBJECTS*/);
    if (d == IntPtr.Zero) return "open-failed err=" + Marshal.GetLastWin32Error();
    var sb = new StringBuilder(256); int n; bool ok = GetUserObjectInformation(d, 2 /*UOI_NAME*/, sb, 512, out n); int e = Marshal.GetLastWin32Error(); CloseDesktop(d);
    return ok ? sb.ToString() : ("name-failed err=" + e);
  }
  public static bool ScreenSaverRunning() { int r = 0; SystemParametersInfo(0x0072, 0, ref r, 0); return r != 0; }
  public static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static uint PidOf(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static string CursorText() { POINT p; GetCursorPos(out p); return p.X + "," + p.Y; }
  public static string RectText(IntPtr h) { RECT r; GetWindowRect(h, out r); return r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom; }
  public static int[] Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return new int[] { r.Left, r.Top, r.Right, r.Bottom }; }
  public static string Children(IntPtr top) {
    var l = new List<string>();
    EnumChildWindows(top, (h, x) => { RECT r; GetWindowRect(h, out r); l.Add(h.ToInt64() + ":" + ClassOf(h) + ":" + (IsWindowVisible(h) ? "vis" : "hid") + ":" + (r.Right - r.Left) + "x" + (r.Bottom - r.Top)); return l.Count < 60; }, IntPtr.Zero);
    return string.Join(" | ", l);
  }
  // Deepest visible child of `top` under a screen point, regardless of other top-level windows covering it (z-order between
  // top-level windows is ignored, unlike WindowFromPoint). This is the "child HWND under the point" of level 3.
  public static IntPtr DeepChild(IntPtr top, int sx, int sy) {
    IntPtr cur = top;
    for (int i = 0; i < 32; i++) {
      POINT p; p.X = sx; p.Y = sy; ScreenToClient(cur, ref p);
      IntPtr c = ChildWindowFromPointEx(cur, p, 0x0001 /*SKIPINVISIBLE*/ | 0x0004 /*SKIPTRANSPARENT*/);
      if (c == IntPtr.Zero || c == cur) return cur;
      cur = c;
    }
    return cur;
  }
  static IntPtr LP(int x, int y) { return (IntPtr)(((y & 0xFFFF) << 16) | (x & 0xFFFF)); }
  static string R(bool ok) { return ok ? "posted" : ("post-failed err=" + Marshal.GetLastWin32Error()); }
  // Level 3: mouse messages carry CLIENT coordinates of the receiving window; WM_MOUSEWHEEL carries SCREEN coordinates.
  public static string PostClick(IntPtr h, int sx, int sy, string kind) {
    POINT p; p.X = sx; p.Y = sy; ScreenToClient(h, ref p); IntPtr lp = LP(p.X, p.Y); var o = new StringBuilder();
    PostMessage(h, 0x0200 /*WM_MOUSEMOVE*/, IntPtr.Zero, lp);
    if (kind == "right") { o.Append(R(PostMessage(h, 0x0204, (IntPtr)0x0002, lp))); o.Append(","); o.Append(R(PostMessage(h, 0x0205, IntPtr.Zero, lp))); }
    else {
      o.Append(R(PostMessage(h, 0x0201, (IntPtr)0x0001, lp))); o.Append(","); o.Append(R(PostMessage(h, 0x0202, IntPtr.Zero, lp)));
      if (kind == "double") { o.Append(","); o.Append(R(PostMessage(h, 0x0203 /*DBLCLK*/, (IntPtr)0x0001, lp))); o.Append(","); o.Append(R(PostMessage(h, 0x0202, IntPtr.Zero, lp))); }
    }
    return o.ToString() + " client=" + p.X + "," + p.Y;
  }
  public static string PostDrag(IntPtr h, int sx1, int sy1, int sx2, int sy2, int steps, int sleepMs) {
    POINT a; a.X = sx1; a.Y = sy1; ScreenToClient(h, ref a); POINT b; b.X = sx2; b.Y = sy2; ScreenToClient(h, ref b); var o = new StringBuilder();
    o.Append(R(PostMessage(h, 0x0201, (IntPtr)0x0001, LP(a.X, a.Y))));
    for (int i = 1; i <= steps; i++) { int x = a.X + (b.X - a.X) * i / steps, y = a.Y + (b.Y - a.Y) * i / steps; PostMessage(h, 0x0200, (IntPtr)0x0001, LP(x, y)); System.Threading.Thread.Sleep(sleepMs); }
    o.Append(","); o.Append(R(PostMessage(h, 0x0202, IntPtr.Zero, LP(b.X, b.Y))));
    return o.ToString();
  }
  public static string PostWheel(IntPtr h, int sx, int sy, int delta) { return R(PostMessage(h, 0x020A, (IntPtr)((delta & 0xFFFF) << 16), LP(sx, sy))); }
  public static string PostChars(IntPtr h, string s) { var o = new StringBuilder(); foreach (char c in s) { if (!PostMessage(h, 0x0102 /*WM_CHAR*/, (IntPtr)c, (IntPtr)1)) return "post-failed err=" + Marshal.GetLastWin32Error(); } return "posted " + s.Length; }
  // vk with optional ctrl: WM_KEYDOWN/UP. Background apps read GetKeyState for ctrl, which a posted message cannot set; we post VK_CONTROL too.
  public static string PostKey(IntPtr h, int vk, bool ctrl) {
    uint sc = MapVirtualKey((uint)vk, 0); var o = new StringBuilder();
    if (ctrl) o.Append(R(PostMessage(h, 0x0100, (IntPtr)0x11, (IntPtr)(1 | (MapVirtualKey(0x11, 0) << 16))))).Append(",");
    o.Append(R(PostMessage(h, 0x0100, (IntPtr)vk, (IntPtr)(1 | (sc << 16)))));
    if (ctrl && vk >= 0x41 && vk <= 0x5A) PostMessage(h, 0x0102, (IntPtr)(vk - 0x40), (IntPtr)(1 | (sc << 16))); // ctrl+letter also yields a control char
    o.Append(",").Append(R(PostMessage(h, 0x0101, (IntPtr)vk, (IntPtr)(1 | (sc << 16) | (3u << 30)))));
    if (ctrl) o.Append(",").Append(R(PostMessage(h, 0x0101, (IntPtr)0x11, (IntPtr)(1 | (MapVirtualKey(0x11, 0) << 16) | (3u << 30)))));
    return o.ToString();
  }
  // Level 2.
  public static string Front(IntPtr h) {
    bool ok = SetForegroundWindow(h); int e = Marshal.GetLastWin32Error(); System.Threading.Thread.Sleep(250);
    IntPtr fg = GetForegroundWindow();
    return "SetForegroundWindow=" + ok + " err=" + e + " foreground_now=" + fg.ToInt64() + " is_target=" + (fg == h);
  }
  // Level 1. Absolute mouse over the virtual screen.
  static INPUT M(int sx, int sy, uint flags, int data) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    var i = new INPUT(); i.type = 0; i.u.mi.dx = (int)(((long)(sx - vx) * 65535) / (vw - 1)); i.u.mi.dy = (int)(((long)(sy - vy) * 65535) / (vh - 1));
    i.u.mi.dwFlags = flags | 0x8000 /*ABSOLUTE*/ | 0x4000 /*VIRTUALDESK*/ | 0x0001 /*MOVE*/; i.u.mi.mouseData = (uint)data; return i;
  }
  static string S(INPUT[] a) { uint n = SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); return n == a.Length ? ("sent " + n) : ("sent " + n + " of " + a.Length + " err=" + Marshal.GetLastWin32Error()); }
  public static string SiClick(int sx, int sy, string kind) {
    var l = new List<INPUT>(); l.Add(M(sx, sy, 0, 0));
    uint dn = kind == "right" ? 0x0008u : 0x0002u, up = kind == "right" ? 0x0010u : 0x0004u;
    l.Add(M(sx, sy, dn, 0)); l.Add(M(sx, sy, up, 0)); if (kind == "double") { l.Add(M(sx, sy, dn, 0)); l.Add(M(sx, sy, up, 0)); }
    return S(l.ToArray());
  }
  public static string SiDrag(int x1, int y1, int x2, int y2, int steps) {
    string r = S(new INPUT[] { M(x1, y1, 0, 0), M(x1, y1, 0x0002, 0) });
    for (int i = 1; i <= steps; i++) { S(new INPUT[] { M(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps, 0, 0) }); System.Threading.Thread.Sleep(15); }
    return r + "," + S(new INPUT[] { M(x2, y2, 0x0004, 0) });
  }
  public static string SiWheel(int sx, int sy, int delta) { return S(new INPUT[] { M(sx, sy, 0, 0), M(sx, sy, 0x0800 /*WHEEL*/, delta) }); }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  public static string SiText(string s) { var l = new List<INPUT>(); foreach (char c in s) { l.Add(K(0, c, 0x0004 /*UNICODE*/)); l.Add(K(0, c, 0x0004 | 0x0002)); } return S(l.ToArray()); }
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  // Typing as key-down/up pairs only (no WM_CHAR): the app's own TranslateMessage makes the characters.
  public static string PostKeysText(IntPtr h, string s) {
    foreach (char c in s) { int vk = VkKeyScan(c) & 0xFF; uint sc = MapVirtualKey((uint)vk, 0);
      if (!PostMessage(h, 0x0100, (IntPtr)vk, (IntPtr)(1 | (sc << 16)))) return "post-failed err=" + Marshal.GetLastWin32Error();
      PostMessage(h, 0x0101, (IntPtr)vk, (IntPtr)(1 | (sc << 16) | (3u << 30))); }
    return "posted keydown/up x" + s.Length;
  }
  public static string PostKeyHold(IntPtr h, int vk, int n, int sleepMs) {
    uint sc = MapVirtualKey((uint)vk, 0); bool ext = vk >= 0x21 && vk <= 0x28; uint e = ext ? (1u << 24) : 0;
    for (int i = 0; i < n; i++) { if (!PostMessage(h, 0x0100, (IntPtr)vk, (IntPtr)(1 | (sc << 16) | e | (i > 0 ? (1u << 30) : 0)))) return "post-failed err=" + Marshal.GetLastWin32Error(); System.Threading.Thread.Sleep(sleepMs); }
    return R(PostMessage(h, 0x0101, (IntPtr)vk, (IntPtr)(1 | (sc << 16) | e | (3u << 30)))) + " held " + n;
  }
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  // No-focus window moves: raise in z-order without activating (SWP_NOACTIVATE|NOMOVE|NOSIZE), or minimise + restore no-activate.
  public static string RaiseNoActivate(IntPtr h) { bool ok = SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0010 | 0x0002 | 0x0001); return "SetWindowPos(TOP,NOACTIVATE)=" + ok + " err=" + Marshal.GetLastWin32Error(); }
  public static string MinRestoreNoActivate(IntPtr h) { bool a = ShowWindow(h, 7 /*SHOWMINNOACTIVE*/); System.Threading.Thread.Sleep(700); bool b = ShowWindow(h, 4 /*SHOWNOACTIVATE*/); return "ShowWindow(MINNOACTIVE)=" + a + " ShowWindow(SHOWNOACTIVATE)=" + b; }
  // SW_MINIMIZE hands activation to the next window in z-order (the system picks it), then restore without activation.
  public static string MinimizeRestoreNoActivate(IntPtr h) { bool a = ShowWindow(h, 6 /*MINIMIZE*/); System.Threading.Thread.Sleep(700); bool b = ShowWindow(h, 4 /*SHOWNOACTIVATE*/); return "ShowWindow(MINIMIZE)=" + a + " ShowWindow(SHOWNOACTIVATE)=" + b; }
  public static string SiKeyHold(int vk, int ms) { var d = new INPUT[] { K((ushort)vk, 0, (vk >= 0x21 && vk <= 0x28) ? 1u : 0u) }; string r = S(d); System.Threading.Thread.Sleep(ms); return r + "," + S(new INPUT[] { K((ushort)vk, 0, ((vk >= 0x21 && vk <= 0x28) ? 1u : 0u) | 0x0002) }); }
  public static string SiKey(int vk, bool ctrl) {
    var l = new List<INPUT>(); if (ctrl) l.Add(K(0x11, 0, 0)); l.Add(K((ushort)vk, 0, 0)); l.Add(K((ushort)vk, 0, 0x0002)); if (ctrl) l.Add(K(0x11, 0, 0x0002));
    return S(l.ToArray());
  }
}
'@
}
