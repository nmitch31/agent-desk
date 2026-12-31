# Agent Desk computer use: the one process that looks at the screen and moves the mouse and keyboard (Windows only).
# computer-mcp.mjs starts it and talks to it with one JSON command per line on stdin; each answer is one JSON line on
# stdout. A watcher thread also writes {"event":"stop",...} the moment the person presses Esc or takes the mouse, so the
# run stops at once (the user, 2026-12-30: Careful only, a big Stop, Esc stops it).
# It works on one screen (DESK_COMPUTER_SCREEN: 0 = the main screen, else the index in the screens list); coordinates in
# and out are relative to that screen. Mouse movement on other screens never stops it (2026-12-31: with Agent Desk on a
# second monitor, using the page counted as "you moved the mouse"), and a click puts the cursor back on the other screen.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

// The strip at the bottom of the screen while Agent Desk is in control: never takes focus, lets clicks through, and is
// left out of screenshots (so Claude sees what is under it).
public class DeskBanner : Form {
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get { var cp = base.CreateParams; cp.ExStyle |= 0x08000000 | 0x8 | 0x80 | 0x20 | 0x80000; return cp; }
  }
  protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); SetWindowDisplayAffinity(Handle, 0x11); }
}

public static class DeskPc {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);

  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  const uint KEYUP = 2, UNICODE = 4, EXTENDED = 1;
  static readonly object gate = new object();
  static readonly object outLock = new object();
  static volatile bool busy;
  static long quietUntil; // ticks: ignore Esc / mouse changes the helper itself just made
  static int lastX, lastY;
  static volatile bool armed;
  public static Rectangle Area; // the screen it works on, in desktop pixels

  static DeskBanner banner;

  public static void ShowBanner(string text) {
    if (banner != null) return;
    var ready = new ManualResetEvent(false);
    var t = new Thread(() => {
      var area = Screen.FromRectangle(Area).WorkingArea;
      banner = new DeskBanner { FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, TopMost = true,
        ShowInTaskbar = false, BackColor = Color.FromArgb(150, 20, 30), Opacity = 0.92, Width = 760, Height = 36 };
      banner.Location = new Point(area.Left + (area.Width - banner.Width) / 2, area.Bottom - banner.Height - 6);
      var label = new Label { Text = text, ForeColor = Color.White, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        Font = new Font("Segoe UI", 11, FontStyle.Bold) };
      banner.Controls.Add(label);
      banner.Shown += (s, e) => ready.Set();
      Application.Run(banner);
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.STA);
    t.Start();
    ready.WaitOne(3000);
  }

  public static void HideBanner() {
    var b = banner;
    if (b == null) return;
    try { b.BeginInvoke(new Action(() => b.Close())); } catch { }
    banner = null;
  }

  public static int Width { get { return Area.Width; } }
  public static int Height { get { return Area.Height; } }

  // Per-monitor aware (so a 125% laptop screen and a 100% monitor both use real pixels), then pick the screen.
  public static void Init(int index) {
    try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); } catch { SetProcessDPIAware(); }
    var all = Screens();
    Area = index > 0 && index < all.Length ? all[index].Bounds : Screen.PrimaryScreen.Bounds;
    POINT p; GetCursorPos(out p); lastX = p.X; lastY = p.Y;
  }

  // The main screen first, then the others left to right, top to bottom.
  public static Screen[] Screens() {
    return Screen.AllScreens.OrderBy(s => s.Primary ? 0 : 1).ThenBy(s => s.Bounds.X).ThenBy(s => s.Bounds.Y).ToArray();
  }

  public static string ScreenList() {
    return "[" + string.Join(",", Screens().Select((s, i) => "{\"index\":" + i + ",\"width\":" + s.Bounds.Width + ",\"height\":" + s.Bounds.Height +
      ",\"x\":" + s.Bounds.X + ",\"y\":" + s.Bounds.Y + ",\"primary\":" + (s.Primary ? "true" : "false") + "}")) + "]";
  }

  static bool OnArea(int x, int y) { return Area.Contains(x, y); }

  public static void Write(string line) { lock (outLock) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

  // Esc (pressed by the person, not sent by us), or the mouse moved more than 30 px from where we left it and is now on
  // the screen it works on: stop. Moving the mouse around another screen (Agent Desk on a second monitor) is fine.
  public static void Watch() {
    var t = new Thread(() => {
      while (true) {
        Thread.Sleep(40);
        if (!armed || busy || DateTime.UtcNow.Ticks < Interlocked.Read(ref quietUntil)) { GetAsyncKeyState(0x1B); continue; }
        bool esc = (GetAsyncKeyState(0x1B) & 0x8000) != 0;
        POINT p; GetCursorPos(out p);
        int dx = p.X - lastX, dy = p.Y - lastY;
        string why = esc ? "esc" : (dx * dx + dy * dy > 900 && OnArea(p.X, p.Y) ? "mouse" : null);
        if (why == null && !OnArea(p.X, p.Y)) { lastX = p.X; lastY = p.Y; }
        if (why != null) { armed = false; HideBanner(); Write("{\"event\":\"stop\",\"why\":\"" + why + "\"}"); }
      }
    });
    t.IsBackground = true;
    t.Start();
  }

  public static void Begin() { busy = true; }
  // moved: the helper moved the mouse itself, so where it is now is where "we left it".
  public static void End(bool moved) {
    if (moved || !armed) { POINT p; GetCursorPos(out p); lastX = p.X; lastY = p.Y; }
    Interlocked.Exchange(ref quietUntil, DateTime.UtcNow.AddMilliseconds(250).Ticks);
    busy = false; armed = true;
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    var i = new INPUT { type = 1 }; i.u.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags }; return i;
  }
  static INPUT Mouse(uint flags, uint data) {
    var i = new INPUT { type = 0 }; i.u.mi = new MOUSEINPUT { dwFlags = flags, mouseData = data }; return i;
  }
  static void Send(params INPUT[] list) { SendInput((uint)list.Length, list, Marshal.SizeOf(typeof(INPUT))); }

  // x, y: pixels on the screen it works on.
  public static void MoveTo(int x, int y) { SetCursorPos(Area.X + x, Area.Y + y); Thread.Sleep(30); }

  // The person's cursor was on another screen: put it back there after a click, drag or scroll (not after a hover move).
  static POINT Before() { POINT p; GetCursorPos(out p); return p; }
  static void Restore(POINT p) { if (!OnArea(p.X, p.Y)) { Thread.Sleep(40); SetCursorPos(p.X, p.Y); } }

  // button: left / right / middle; count: 1 or 2.
  public static void Click(int x, int y, string button, int count) {
    var before = Before();
    MoveTo(x, y);
    uint down = 2, up = 4;
    if (button == "right") { down = 8; up = 16; } else if (button == "middle") { down = 32; up = 64; }
    for (int n = 0; n < count; n++) { Send(Mouse(down, 0), Mouse(up, 0)); Thread.Sleep(60); }
    Restore(before);
  }

  public static void Drag(int x1, int y1, int x2, int y2) {
    var before = Before();
    MoveTo(x1, y1); Send(Mouse(2, 0)); Thread.Sleep(80);
    for (int s = 1; s <= 12; s++) { SetCursorPos(Area.X + x1 + (x2 - x1) * s / 12, Area.Y + y1 + (y2 - y1) * s / 12); Thread.Sleep(15); }
    Thread.Sleep(60); Send(Mouse(4, 0));
    Restore(before);
  }

  // Positive amount scrolls down (one notch = 120).
  public static void Scroll(int x, int y, int notches, bool horizontal) {
    var before = Before();
    MoveTo(x, y);
    int amount = horizontal ? notches * 120 : -notches * 120;
    Send(Mouse(horizontal ? 0x1000u : 0x0800u, unchecked((uint)amount)));
    Thread.Sleep(60);
    Restore(before);
  }

  public static void Type(string text) {
    foreach (char c in text) {
      if (c == '\n') { Send(Key(0x0D, 0, 0), Key(0x0D, 0, KEYUP)); }
      else if (c == '\r') continue;
      else Send(Key(0, c, UNICODE), Key(0, c, UNICODE | KEYUP));
      Thread.Sleep(4);
    }
  }

  // A chord of virtual keys: press in order, release in reverse.
  public static void Chord(int[] keys) {
    var ext = new int[] { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B };
    var down = keys.Select(k => Key((ushort)k, 0, ext.Contains(k) ? EXTENDED : 0)).ToArray();
    var up = keys.Reverse().Select(k => Key((ushort)k, 0, KEYUP | (ext.Contains(k) ? EXTENDED : 0))).ToArray();
    Send(down); Thread.Sleep(30); Send(up);
  }

  public static int[] Cursor() { POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y }; }

  // The screen it works on, scaled to width w, as JPEG at quality q.
  public static byte[] Shot(int w, long q) {
    int W = Width, H = Height;
    using (var full = new Bitmap(W, H)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(Area.X, Area.Y, 0, 0, new Size(W, H));
      int h = (int)Math.Round((double)H * w / W);
      using (var small = new Bitmap(w, h)) {
        using (var g = Graphics.FromImage(small)) {
          g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g.DrawImage(full, 0, 0, w, h);
        }
        var codec = ImageCodecInfo.GetImageEncoders().First(e => e.MimeType == "image/jpeg");
        var ps = new EncoderParameters(1); ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, q);
        using (var ms = new MemoryStream()) { small.Save(ms, codec, ps); return ms.ToArray(); }
      }
    }
  }

  // Is keyboard focus in a password box? (UI Automation IsPassword.) Errors count as "no".
  public static bool FocusIsPassword() {
    try { var e = AutomationElement.FocusedElement; return e != null && e.Current.IsPassword; } catch { return false; }
  }

  public static string ForegroundTitle() { return Title(GetForegroundWindow()); }
  public static string ForegroundApp() { return App(GetForegroundWindow()); }

  static string Title(IntPtr h) { var s = new System.Text.StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  static string App(IntPtr h) {
    try { uint pid; GetWindowThreadProcessId(h, out pid); return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }

  // The top-level window under a point on the screen it works on: { title, app }.
  public static string[] WindowAt(int x, int y) {
    var h = GetAncestor(WindowFromPoint(new POINT { X = Area.X + x, Y = Area.Y + y }), 2);
    return new string[] { Title(h), App(h) };
  }
}
"@

$screen = 0
if ($env:DESK_COMPUTER_SCREEN -match '^\d+$') { $screen = [int]$env:DESK_COMPUTER_SCREEN }
[DeskPc]::Init($screen)
if ($args -contains "--screens") { [Console]::Out.WriteLine([DeskPc]::ScreenList()); exit 0 }
[DeskPc]::Watch()
[DeskPc]::Write((@{ event = "ready"; width = [DeskPc]::Width; height = [DeskPc]::Height } | ConvertTo-Json -Compress))

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $out = @{ id = $null; ok = $true }
  try {
    $c = $line | ConvertFrom-Json
    $out.id = $c.id
    [DeskPc]::Begin()
    try {
      switch ($c.op) {
        "shot" { $out.jpeg = [Convert]::ToBase64String([DeskPc]::Shot([int]$c.w, [long]$c.q)) }
        "click" { [DeskPc]::Click([int]$c.x, [int]$c.y, [string]$c.button, [int]$c.count) }
        "move" { [DeskPc]::MoveTo([int]$c.x, [int]$c.y) }
        "drag" { [DeskPc]::Drag([int]$c.x, [int]$c.y, [int]$c.x2, [int]$c.y2) }
        "scroll" { [DeskPc]::Scroll([int]$c.x, [int]$c.y, [int]$c.n, [bool]$c.horizontal) }
        "type" { [DeskPc]::Type([string]$c.text) }
        "keys" { [DeskPc]::Chord([int[]]$c.keys) }
        "password" { $out.password = [DeskPc]::FocusIsPassword() }
        "cursor" { $p = [DeskPc]::Cursor(); $out.x = $p[0]; $out.y = $p[1] }
        "window" { $out.title = [DeskPc]::ForegroundTitle() }
        "at" { $w = [DeskPc]::WindowAt([int]$c.x, [int]$c.y); $out.atTitle = $w[0]; $out.atApp = $w[1] }
        "banner" { [DeskPc]::ShowBanner([string]$c.text) }
        default { throw "Unknown op $($c.op)" }
      }
    } finally { [DeskPc]::End(@("click", "move", "drag", "scroll") -contains $c.op) }
  } catch {
    $out.ok = $false
    $out.error = $_.Exception.Message
  }
  $out.window = [DeskPc]::ForegroundTitle()
  $out.app = [DeskPc]::ForegroundApp()
  [DeskPc]::Write(($out | ConvertTo-Json -Compress))
}
