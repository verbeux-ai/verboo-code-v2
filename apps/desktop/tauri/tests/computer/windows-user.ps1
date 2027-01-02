# Acts as the person at a Windows computer. Each line is an action with its
# values after tabs, and each answer is one line.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Desktop {
  public struct Rect { public int Left, Top, Right, Bottom; }
  public struct Point { public int X, Y; }
  delegate bool Each(IntPtr window, IntPtr value);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr value);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  static string Title(IntPtr window) { var text = new StringBuilder(512); GetWindowText(window, text, 512); return text.ToString(); }
  public static string Front() { return Title(GetForegroundWindow()); }
  public static string Pointer() { Point point; GetCursorPos(out point); return point.X + " " + point.Y; }
  public static void Move(int x, int y) { SetCursorPos(x, y); }
  public static void Key(byte[] keys) {
    foreach (var key in keys) keybd_event(key, 0, 0, UIntPtr.Zero);
    Array.Reverse(keys);
    foreach (var key in keys) keybd_event(key, 0, 2, UIntPtr.Zero);
  }
  // Without the invisible border that Windows adds for the shadow.
  public static string Sizes() {
    var sizes = new List<string>();
    EnumWindows((window, value) => {
      Rect rect;
      if (IsWindowVisible(window) && Title(window) == "Verboo Code" && GetClientRect(window, out rect))
        sizes.Add(rect.Right + "x" + rect.Bottom);
      return true;
    }, IntPtr.Zero);
    return String.Join(" ", sizes);
  }
}
'@
$codes = @{ ctrl = 0x11; space = 0x20; Return = 0x0D; Escape = 0x1B }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $action, $values = $line -split "`t"
  $answer = switch ($action) {
    'front' { [Desktop]::Front() }
    'pointer' { [Desktop]::Pointer() }
    'sizes' { [Desktop]::Sizes() }
    'move' { [Desktop]::Move([int][double]@($values)[0], [int][double]@($values)[1]); 'done' }
    'key' { [Desktop]::Key([byte[]](@($values)[0] -split '\+' | ForEach-Object { $codes[$_] })); 'done' }
    'type' { [System.Windows.Forms.SendKeys]::SendWait(@($values)[0]); 'done' }
  }
  [Console]::Out.WriteLine($answer)
  [Console]::Out.Flush()
}
