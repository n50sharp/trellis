"""variant.py <uia-helper.ps1> <out.ps1>: a copy of the helper for the cu47 probe only. Its Type first reads variant.txt: 'base' runs the
helper's own code unchanged; 'old' sends as before cu47 (no pause); every other name is 'old' with ONE thing changed. Never shipped."""
import sys
src = open(sys.argv[1], encoding='utf-8-sig').read()
head = '  public static string Type(IntPtr top, string text) {\n    IntPtr front = Guard(top);'
assert src.count(head) == 1, 'Type not found once'
probe = r'''  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char c);
  static void Many(INPUT[] x) {
    uint t0 = Now(); uint n = SendInput((uint)x.Length, x, Marshal.SizeOf(typeof(INPUT)));
    lock (gate) { if (!ownSet || unchecked(t0 - ownTo) > 2000u) ownFrom = t0; ownTo = Now(); ownSet = true; }
    if (n != x.Length) throw Err("background_unavailable", "SendInput took " + n + " of " + x.Length);
  }
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr p);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr p);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint t);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  // F-<name>: the app (only the probe's own Notepad or form) stands still for 0.6 s while the text is sent, as when it is busy
  static void Freeze(IntPtr front) {
    uint pid; GetWindowThreadProcessId(front, out pid); string n = ProgramOf(pid).ToLowerInvariant();
    if (n != "notepad" && n != "powershell") throw Err("uia_failed", "freeze refused: " + n);
    Process p = Process.GetProcessById((int)pid); IntPtr ph = p.Handle; NtSuspendProcess(ph);
    Thread t = new Thread(delegate() { try { Thread.Sleep(600); } finally { NtResumeProcess(ph); p.Dispose(); } }); t.Start();
  }
  static string Probe(IntPtr front, string text, string v) {
    int ms = 0; if (v.StartsWith("pause")) ms = int.Parse(v.Substring(5));
    if (v.StartsWith("settle")) { Thread.Sleep(int.Parse(v.Substring(6))); }
    List<INPUT> all = new List<INPUT>();
    foreach (char ch in text) {
      INPUT d = Kbd(0, ch, 0x0004), u = Kbd(0, ch, 0x0004 | 0x0002);
      if (ch == '\n') { d = Kbd(0x0D, 0, 0); u = Kbd(0x0D, 0, 0x0002); }   // Enter, as the helper does
      if (v == "vk") { ushort k = (ushort)(VkKeyScan(ch) & 0xFF); d = Kbd(k, 0, 0); u = Kbd(k, 0, 0x0002); }
      if (v == "scan") { uint k = (uint)(VkKeyScan(ch) & 0xFF); ushort sc = (ushort)MapVirtualKey(k, 0); d = Kbd((ushort)k, sc, 0); u = Kbd((ushort)k, sc, 0x0002); }
      if (v == "one") { all.Add(d); all.Add(u); continue; }
      if (v != "noguard") Still(front);
      if (v == "pair") { Many(new INPUT[] { d, u }); continue; }
      Down(d, u, "char"); Up(u, "char");
      if (ms > 0) Thread.Sleep(ms);
      if (v == "ack") { IntPtr z; SendMessageTimeout(front, 0, IntPtr.Zero, IntPtr.Zero, 0x2, 2000, out z); }   // the window answers before the next key
    }
    if (v == "one") Many(all.ToArray());
    return "SendInput";
  }
'''
use = '    string probeV = System.IO.File.ReadAllText(@"C:\\Users\\Public\\cu47-proof\\variant.txt").Trim(); if (probeV.StartsWith("F-")) { probeV = probeV.Substring(2); Freeze(front); } if (probeV != "base") return Probe(front, text, probeV);\n'
open(sys.argv[2], 'w', encoding='utf-8', newline='\n').write(src.replace(head, probe + head + '\n' + use))
