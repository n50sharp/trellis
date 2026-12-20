# Picture of a window that is behind other windows, without focus: a DWM thumbnail of the window drawn into a small
# topmost no-activate form, copied from the screen. Only a 48x24 grid of brightness numbers is kept (never the image).
if (-not ('Cu2Thumb' -as [type])) {
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Windows.Forms; using System.Runtime.InteropServices;
public class Cu2Thumb : Form {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct DTP { public uint dwFlags; public RECT dst; public RECT src; public byte opacity; public int vis; public int clientOnly; }
  [DllImport("dwmapi.dll")] static extern int DwmRegisterThumbnail(IntPtr dest, IntPtr src, out IntPtr th);
  [DllImport("dwmapi.dll")] static extern int DwmUnregisterThumbnail(IntPtr th);
  [DllImport("dwmapi.dll")] static extern int DwmUpdateThumbnailProperties(IntPtr th, ref DTP p);
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams { get { var cp = base.CreateParams; cp.ExStyle |= 0x08000000 | 0x80 | 0x8; return cp; } }
  // src rect is relative to the source window's top-left corner (window rect, not client).
  public static double[] Sig(IntPtr srcTop, int sx, int sy, int sw, int sh, int dw, int dh, out string info) {
    var f = new Cu2Thumb(); f.FormBorderStyle = FormBorderStyle.None; f.StartPosition = FormStartPosition.Manual; f.Location = new Point(0, 0); f.Size = new Size(dw, dh); f.ShowInTaskbar = false; f.BackColor = Color.Magenta;
    f.Show(); Application.DoEvents(); IntPtr th; int hr = DwmRegisterThumbnail(f.Handle, srcTop, out th);
    var p = new DTP(); p.dwFlags = 1 | 2 | 4 | 8; p.dst.R = dw; p.dst.B = dh; p.src.L = sx; p.src.T = sy; p.src.R = sx + sw; p.src.B = sy + sh; p.opacity = 255; p.vis = 1;
    int hr2 = DwmUpdateThumbnailProperties(th, ref p);
    for (int i = 0; i < 6; i++) { Application.DoEvents(); System.Threading.Thread.Sleep(80); }
    var bmp = new Bitmap(dw, dh); using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(0, 0, 0, 0, new Size(dw, dh));
    DwmUnregisterThumbnail(th); f.Close(); f.Dispose(); Application.DoEvents();
    int gx = 48, gy = 24; var r = new double[gx * gy]; double sum = 0; var set = new System.Collections.Generic.HashSet<int>(); int magenta = 0;
    for (int y = 0; y < gy; y++) for (int x = 0; x < gx; x++) { var c = bmp.GetPixel(x * (dw - 1) / (gx - 1), y * (dh - 1) / (gy - 1)); double l = 0.299 * c.R + 0.587 * c.G + 0.114 * c.B; r[y * gx + x] = l; sum += l; set.Add((c.R / 32) * 64 + (c.G / 32) * 8 + c.B / 32); if (c.R > 240 && c.G < 20 && c.B > 240) magenta++; }
    bmp.Dispose(); info = "thumb hr=" + hr + "/" + hr2 + " mean=" + Math.Round(sum / r.Length, 1) + " colours=" + set.Count + " magenta_cells=" + magenta; return r;
  }
  public static string Diff(double[] a, double[] b) { double s = 0; int ch = 0; for (int i = 0; i < a.Length; i++) { double d = Math.Abs(a[i] - b[i]); s += d; if (d > 12) ch++; } return "meandiff=" + Math.Round(s / a.Length, 2) + " changed_cells=" + ch + "/" + a.Length; }
  public static int Changed(double[] a, double[] b) { int ch = 0; for (int i = 0; i < a.Length; i++) if (Math.Abs(a[i] - b[i]) > 12) ch++; return ch; }
}
'@
}
