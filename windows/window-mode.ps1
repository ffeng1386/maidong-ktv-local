# 切換 full / mini：只搬現有的狀態列與 mpv 視窗，不關掉、不重開。
# 由 server.js 的 POST /api/v1/window/mode 呼叫。
param([string]$Mode = 'mini')

Add-Type -AssemblyName System.Windows.Forms

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MaidongWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int index, int value);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);
}
'@

[MaidongWin]::SetProcessDPIAware() | Out-Null

$root = $PSScriptRoot
$cfg = $null
$cfgPath = Join-Path $root 'config.json'
if (Test-Path $cfgPath) { try { $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json } catch { } }

$barPx = if ($cfg -and $null -ne $cfg.barHeight) { [int]$cfg.barHeight } else { 48 }
if (-not $barPx) { $barPx = 48 }

$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
# 狀態列永遠全寬貼頂端，只有 mpv 影片視窗在 full / mini 之間變
$areaX = $screen.X
$areaY = $screen.Y
$areaW = $screen.Width
if ($Mode -eq 'mini') {
  $videoW = if ($cfg -and $cfg.miniWidth) { [int]$cfg.miniWidth } else { 640 }
  $videoH = if ($cfg -and $cfg.miniHeight) { [int]$cfg.miniHeight } else { 480 }
  $videoX = if ($cfg -and "$($cfg.miniX)" -ne '') { [int]$cfg.miniX } else { $screen.X + 40 }
  $videoY = if ($cfg -and "$($cfg.miniY)" -ne '') { [int]$cfg.miniY } else { $screen.Y + $barPx + 40 }
} else {
  $videoX = $screen.X
  $videoY = $screen.Y + $barPx
  $videoW = $screen.Width
  $videoH = $screen.Height - $barPx
}

$GWL_EXSTYLE = -20
$WS_EX_TOPMOST = 0x00000008
$WS_EX_TOOLWINDOW = 0x00000080
$HWND_NOTOPMOST = [IntPtr](-2)
$DWM_CORNER = 33
$DWM_BORDER = 34
$noRound = 1
$noBorder = [int]0x00000000
$flags = (0x0020 -bor 0x0040 -bor 0x0010)

# ── 狀態列視窗：先從 bar.pid 找 ─────────────────────────────────────────
$barHwnd = [IntPtr]::Zero
$pidFile = Join-Path $root 'bar.pid'
if (Test-Path $pidFile) {
  try {
    $barPid = [int](Get-Content $pidFile -Raw).Trim()
    $proc = Get-Process -Id $barPid -ErrorAction SilentlyContinue
    if ($proc) { $barHwnd = $proc.MainWindowHandle }
  } catch { }
}
# 找不到就用視窗標題當備援
if ($barHwnd -eq [IntPtr]::Zero) {
  $found = Get-Process | Where-Object { $_.MainWindowTitle -like '*MaidongBar*' } | Select-Object -First 1
  if ($found) { $barHwnd = $found.MainWindowHandle }
}
if ($barHwnd -eq [IntPtr]::Zero) {
  Write-Host '[window-mode] 找不到狀態列視窗，請重開 start.bat'
  exit 1
}

$dpi = [MaidongWin]::GetDpiForWindow($barHwnd); if (-not $dpi) { $dpi = 96 }
$titleH = [int][math]::Round(28 * ($dpi / 96.0))

$wr = New-Object MaidongWin+RECT
$cr = New-Object MaidongWin+RECT
$pt = New-Object MaidongWin+POINT
[MaidongWin]::GetWindowRect($barHwnd, [ref]$wr) | Out-Null
[MaidongWin]::GetClientRect($barHwnd, [ref]$cr) | Out-Null
[MaidongWin]::ClientToScreen($barHwnd, [ref]$pt) | Out-Null
$leftInset = $pt.X - $wr.Left
$rightInset = ($wr.Right - $wr.Left) - $leftInset - ($cr.Right - $cr.Left)
$bottomInset = ($wr.Bottom - $wr.Top) - ($pt.Y - $wr.Top) - ($cr.Bottom - $cr.Top)

$winW = $areaW + $leftInset + $rightInset
$winH = $titleH + $barPx + $bottomInset
$finalX = $areaX - $leftInset
$finalY = $areaY - $titleH
$contentW = $areaW

for ($i = 0; $i -lt 3; $i++) {
  [MaidongWin]::SetWindowPos($barHwnd, $HWND_NOTOPMOST, $finalX, $finalY, $winW, $winH, $flags) | Out-Null
  $r = [MaidongWin]::CreateRectRgn($leftInset, $titleH, ($leftInset + $contentW), ($titleH + $barPx))
  [MaidongWin]::SetWindowRgn($barHwnd, $r, $true) | Out-Null
  [MaidongWin]::DwmSetWindowAttribute($barHwnd, $DWM_CORNER, [ref]$noRound, 4) | Out-Null
  [MaidongWin]::DwmSetWindowAttribute($barHwnd, $DWM_BORDER, [ref]$noBorder, 4) | Out-Null
  Start-Sleep -Milliseconds 120
}
$ex = [MaidongWin]::GetWindowLong($barHwnd, $GWL_EXSTYLE)
[MaidongWin]::SetWindowLong($barHwnd, $GWL_EXSTYLE, $ex -bor $WS_EX_TOOLWINDOW) | Out-Null
Write-Host "[window-mode] bar -> ($areaX,$areaY) ${areaW}x${barPx} mode=$Mode"

# ── mpv 視窗 ────────────────────────────────────────────────────────────
$mpvAfter = if ($Mode -eq 'mini') { [IntPtr](-2) } else { [IntPtr](-1) }
$mpvProc = Get-Process mpv -ErrorAction SilentlyContinue | Select-Object -First 1
if ($mpvProc -and $mpvProc.MainWindowHandle -ne [IntPtr]::Zero) {
  [MaidongWin]::SetWindowPos($mpvProc.MainWindowHandle, $mpvAfter, $videoX, $videoY, $videoW, $videoH, 0x0040) | Out-Null
  Write-Host "[window-mode] mpv -> ($videoX,$videoY) ${videoW}x${videoH}"
} else {
  Write-Host '[window-mode] 找不到 mpv 視窗'
}
exit 0

