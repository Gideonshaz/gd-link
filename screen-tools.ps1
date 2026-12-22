param(
  [ValidateSet('screenshot','screen_info','cursor_info','list_windows','focus_window','mouse_move','mouse_click','mouse_drag','mouse_scroll','type_text','press_key')]
  [string]$Action,
  [int]$X = 0,
  [int]$Y = 0,
  [int]$EndX = 0,
  [int]$EndY = 0,
  [int]$Steps = 20,
  [int]$Width = 1024,
  [string]$WindowTitle = '',
  [int]$Delta = 0,
  [string]$Button = 'left',
  [int]$Count = 1,
  [string]$TextBase64 = '',
  [string]$Key = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GDInput {
  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lparam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public MOUSEINPUT mi;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk, wScan;
    public uint dwFlags, time;
    public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx, dy;
    public uint mouseData, dwFlags, time;
    public IntPtr dwExtraInfo;
  }
  public static void Type(string s) {
    foreach (char c in s) {
      var inputs = new INPUT[2];
      inputs[0].type = 1;
      inputs[0].U.ki.wScan = c;
      inputs[0].U.ki.dwFlags = 4;
      inputs[1].type = 1;
      inputs[1].U.ki.wScan = c;
      inputs[1].U.ki.dwFlags = 6;
      if (SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT))) != 2)
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
  }
}
'@

$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
function ListWindows {
  $found = New-Object System.Collections.Generic.List[object]
  $callback = [GDInput+EnumWindowsProc] {
    param([IntPtr]$hwnd, [IntPtr]$unused)
    if (-not [GDInput]::IsWindowVisible($hwnd)) { return $true }
    $title = New-Object System.Text.StringBuilder 512
    [void][GDInput]::GetWindowText($hwnd,$title,$title.Capacity)
    if ([string]::IsNullOrWhiteSpace($title.ToString())) { return $true }
    $rect = New-Object GDInput+RECT
    if (-not [GDInput]::GetWindowRect($hwnd,[ref]$rect)) { return $true }
    if ($rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { return $true }
    $found.Add(@{title=$title.ToString();handle=$hwnd.ToInt64().ToString();x=$rect.Left;y=$rect.Top;width=$rect.Right-$rect.Left;height=$rect.Bottom-$rect.Top})
    return $true
  }
  [void][GDInput]::EnumWindows($callback,[IntPtr]::Zero)
  return $found
}
function AssertPoint {
  if ($X -lt $bounds.Left -or $X -ge $bounds.Right -or $Y -lt $bounds.Top -or $Y -ge $bounds.Bottom) {
    throw "Point ($X,$Y) outside virtual screen ($($bounds.Left),$($bounds.Top),$($bounds.Width),$($bounds.Height))"
  }
}
function MoveCursor([int]$px, [int]$py) {
  $lastError = 0
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    if ([GDInput]::SetCursorPos($px,$py)) { return }
    $lastError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($attempt -lt 2) { Start-Sleep -Milliseconds 150 }
  }
  throw "Could not move cursor to ($px,$py) after 3 attempts (Win32 error $lastError). The current input desktop may be temporarily unavailable."
}
function AssertForeground {
  if (-not $WindowTitle) { return }
  $foreground = [GDInput]::GetForegroundWindow()
  $title = New-Object System.Text.StringBuilder 512
  [void][GDInput]::GetWindowText($foreground,$title,$title.Capacity)
  if ($title.ToString().IndexOf($WindowTitle,[StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw "'$WindowTitle' is not the foreground window; input was not sent"
  }
}
switch ($Action) {
  'screen_info' {
    @{x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height} | ConvertTo-Json -Compress
  }
  'cursor_info' {
    $point = New-Object GDInput+POINT
    if (-not [GDInput]::GetCursorPos([ref]$point)) { throw 'Could not read cursor position' }
    @{x=$point.X; y=$point.Y} | ConvertTo-Json -Compress
  }
  'list_windows' { @(ListWindows) | ConvertTo-Json -Compress -Depth 3 }
  'focus_window' {
    if (-not $WindowTitle) { throw 'window_title is required' }
    $matches = @(ListWindows | Where-Object { $_.title -like "*$WindowTitle*" })
    if ($matches.Count -ne 1) { throw "Expected one visible window matching '$WindowTitle', found $($matches.Count)" }
    $hwnd = [IntPtr]::new([Int64]::Parse($matches[0].handle))
    [void][GDInput]::ShowWindow($hwnd,9)
    # A background agent cannot always set focus. An Alt tap grants the
    # current process a foreground activation opportunity on Windows.
    [GDInput]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
    [GDInput]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
    [void][GDInput]::SetForegroundWindow($hwnd)
    Start-Sleep -Milliseconds 100
    if ([GDInput]::GetForegroundWindow() -ne $hwnd) {
      $foreground = [GDInput]::GetForegroundWindow()
      [uint32]$pidValue = 0
      $foregroundThread = [GDInput]::GetWindowThreadProcessId($foreground,[ref]$pidValue)
      $currentThread = [GDInput]::GetCurrentThreadId()
      if ($foregroundThread -ne 0 -and $foregroundThread -ne $currentThread -and [GDInput]::AttachThreadInput($currentThread,$foregroundThread,$true)) {
        try { [void][GDInput]::SetForegroundWindow($hwnd) }
        finally { [void][GDInput]::AttachThreadInput($currentThread,$foregroundThread,$false) }
      }
      Start-Sleep -Milliseconds 100
    }
    if ([GDInput]::GetForegroundWindow() -ne $hwnd) {
      [GDInput]::SwitchToThisWindow($hwnd,$true)
      Start-Sleep -Milliseconds 100
    }
    if ([GDInput]::GetForegroundWindow() -ne $hwnd) { throw "Could not focus '$WindowTitle'; input was not sent" }
    'Window focused'
  }
  'screenshot' {
    if ($WindowTitle) {
      $matches = @(ListWindows | Where-Object { $_.title -like "*$WindowTitle*" })
      if ($matches.Count -ne 1) { throw "Expected one visible window matching '$WindowTitle', found $($matches.Count)" }
      $win = $matches[0]
      $left = [Math]::Max($bounds.Left, $win.x)
      $top = [Math]::Max($bounds.Top, $win.y)
      $right = [Math]::Min($bounds.Right, $win.x+$win.width)
      $bottom = [Math]::Min($bounds.Bottom, $win.y+$win.height)
      if ($right -le $left -or $bottom -le $top) { throw 'Window is outside visible desktop' }
      $bounds = [System.Drawing.Rectangle]::new($left,$top,$right-$left,$bottom-$top)
    }
    $Width = [Math]::Max(320, [Math]::Min(1920, $Width))
    $scale = [Math]::Min(1.0, $Width / [double]$bounds.Width)
    $w = [Math]::Max(1, [int][Math]::Round($bounds.Width * $scale))
    $h = [Math]::Max(1, [int][Math]::Round($bounds.Height * $scale))
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bmp)
    Start-Sleep -Milliseconds 150
    try { $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size) }
    catch { throw "Screen capture unavailable (desktop may be locked or disconnected): $($_.Exception.Message)" }
    finally { $graphics.Dispose() }
    $small = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($small)
    try { $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($bmp, 0, 0, $w, $h) }
    finally { $g.Dispose(); $bmp.Dispose() }
    $stream = New-Object System.IO.MemoryStream
    try {
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg' | Select-Object -First 1
      $parameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
      $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]65)
      $small.Save($stream, $codec, $parameters)
      if ($stream.Length -gt 1500000) { throw 'Screenshot exceeds 1.5 MB; request a smaller width' }
      @{mimeType='image/jpeg';data=[Convert]::ToBase64String($stream.ToArray());width=$w;height=$h;screen=@{x=$bounds.X;y=$bounds.Y;width=$bounds.Width;height=$bounds.Height}} | ConvertTo-Json -Compress -Depth 4
    } finally { $stream.Dispose(); $small.Dispose() }
  }
  'mouse_move' {
    AssertPoint
    MoveCursor $X $Y
    'Cursor moved'
  }
  'mouse_click' {
    AssertPoint
    if ($Count -lt 1 -or $Count -gt 2) { throw 'Count must be 1 or 2' }
    MoveCursor $X $Y
    $down = switch ($Button) { 'left' {2} 'right' {8} 'middle' {32} default {throw 'Invalid button'} }
    $up = switch ($Button) { 'left' {4} 'right' {16} 'middle' {64} }
    for ($i=0; $i -lt $Count; $i++) {
      [GDInput]::mouse_event($down,0,0,0,[UIntPtr]::Zero)
      [GDInput]::mouse_event($up,0,0,0,[UIntPtr]::Zero)
      if ($Count -eq 2 -and $i -eq 0) { Start-Sleep -Milliseconds 80 }
    }
    'Click sent'
  }
  'mouse_drag' {
    AssertPoint
    if ($EndX -lt $bounds.Left -or $EndX -ge $bounds.Right -or $EndY -lt $bounds.Top -or $EndY -ge $bounds.Bottom) { throw 'Drag end outside virtual screen' }
    $Steps = [Math]::Max(2,[Math]::Min(80,$Steps))
    MoveCursor $X $Y
    $down = switch ($Button) { 'left' {2} 'right' {8} 'middle' {32} default {throw 'Invalid button'} }
    $up = switch ($Button) { 'left' {4} 'right' {16} 'middle' {64} }
    [GDInput]::mouse_event($down,0,0,0,[UIntPtr]::Zero)
    try {
      for ($i=1; $i -le $Steps; $i++) {
        $nx = [int][Math]::Round($X + ($EndX-$X)*$i/[double]$Steps)
        $ny = [int][Math]::Round($Y + ($EndY-$Y)*$i/[double]$Steps)
        MoveCursor $nx $ny
        Start-Sleep -Milliseconds 15
      }
    } finally { [GDInput]::mouse_event($up,0,0,0,[UIntPtr]::Zero) }
    'Drag sent'
  }
  'mouse_scroll' {
    if ([Math]::Abs([long]$Delta) -gt 2400) { throw 'Scroll delta too large' }
    [GDInput]::mouse_event(0x800,0,0,$Delta,[UIntPtr]::Zero)
    'Scroll sent'
  }
  'type_text' {
    AssertForeground
    $value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64))
    if ($value.Length -gt 2000) { throw 'Text too long (max 2000 characters)' }
    [GDInput]::Type($value)
    "Typed $($value.Length) characters"
  }
  'press_key' {
    AssertForeground
    $parts = $Key.Split('+')
    $keys = @()
    foreach ($part in $parts) {
      $v = switch ($part.Trim().ToLowerInvariant()) {
        'ctrl' {0x11} 'control' {0x11} 'shift' {0x10} 'alt' {0x12}
        'enter' {0x0D} 'return' {0x0D} 'tab' {0x09} 'escape' {0x1B} 'esc' {0x1B}
        'backspace' {0x08} 'delete' {0x2E} 'space' {0x20}
        'up' {0x26} 'down' {0x28} 'left' {0x25} 'right' {0x27}
        'home' {0x24} 'end' {0x23} 'pageup' {0x21} 'pagedown' {0x22}
        'f1' {0x70} 'f2' {0x71} 'f3' {0x72} 'f4' {0x73} 'f5' {0x74}
        default {
          if ($part.Length -ne 1 -or $part -notmatch '^[a-zA-Z0-9]$') { throw "Unsupported key: $part" }
          [int][char]$part.ToUpperInvariant()
        }
      }
      $keys += [byte]$v
    }
    if ($keys.Count -lt 1 -or $keys.Count -gt 4) { throw 'Use 1-4 keys' }
    try { foreach ($v in $keys) { [GDInput]::keybd_event($v,0,0,[UIntPtr]::Zero) } }
    finally { for ($i=$keys.Count-1; $i -ge 0; $i--) { [GDInput]::keybd_event($keys[$i],0,2,[UIntPtr]::Zero) } }
    'Key sent'
  }
}