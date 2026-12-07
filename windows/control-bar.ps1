# 把控制列開成「貼在螢幕頂端、無標題列」的小視窗。
# 由 launch.ps1 呼叫（在 mpv 原生播放模式下使用）。
param([int]$Height = 0)

# 讀 config.json：狀態列高度、以及 full / mini 兩種視窗模式
$cfg = $null
$cfgPath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'config.json'
if (Test-Path $cfgPath) {
  try { $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json } catch { }
}
if (-not $Height -and $cfg -and $null -ne $cfg.barHeight) { $Height = [int]$cfg.barHeight }
if (-not $Height) { $Height = 48 }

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

$barPx = [int]$Height
if (-not $barPx) { $barPx = 48 }
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea

# 狀態列**永遠**全寬貼在螢幕頂端；只有 mpv 影片視窗在 full / mini 之間變大小。
$mode = 'mini'
if ($cfg -and $cfg.windowMode) { $mode = [string]$cfg.windowMode }
$areaX = $screen.X
$areaY = $screen.Y
$areaW = $screen.Width
if ($mode -eq 'mini') {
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
Write-Host "[control-bar] mode=$mode bar=($areaX,$areaY) ${areaW} video=($videoX,$videoY) ${videoW}x${videoH}"

$winW = $areaW
$winX = $areaX
$winY = $areaY

$browsers = @(
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ }
$browser = $browsers | Select-Object -First 1
if (-not $browser) { Write-Host '[control-bar] Edge/Chrome not found'; exit 1 }

# 每次用獨立的 profile：否則新開的 Edge 會把手交給已存在的同 profile 行程，
# Start-Process 拿到的 Process 會立刻結束、MainWindowHandle 永遠是 0。
$profile = Join-Path $env:TEMP ("maidong-bar-" + [guid]::NewGuid().ToString('N').Substring(0, 8))

# 先開一個帶標題列的正常大小視窗，等拿到 HWND 後再改成無邊框置頂
$proc = Start-Process -FilePath $browser -PassThru -ArgumentList @(
  '--app=http://127.0.0.1:8765/bar',
  "--window-size=$winW,$($Height + 40)",
  "--window-position=$winX,$winY",
  "--user-data-dir=$profile",
  '--force-device-scale-factor=1',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=Translate,TranslateUI,EdgeFirstRunExperience,msEdgeFirstRunExperience',
  '--disable-sync',
  '--no-service-autorun',
  '--disable-session-crashed-bubble',
  '--autoplay-policy=no-user-gesture-required'
)

$hwnd = [IntPtr]::Zero
for ($i = 0; $i -lt 60 -and $hwnd -eq [IntPtr]::Zero; $i++) {
  Start-Sleep -Milliseconds 250
  $proc.Refresh()
  if ($proc.HasExited) { break }
  $hwnd = $proc.MainWindowHandle
}
if ($hwnd -eq [IntPtr]::Zero) {
  $found = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*MaidongBar*' } | Select-Object -First 1
  if ($found) { $hwnd = $found.MainWindowHandle }
}
if ($hwnd -eq [IntPtr]::Zero) { Write-Host '[control-bar] cannot get window handle'; exit 1 }

$GWL_STYLE = -16
$GWL_EXSTYLE = -20
$WS_CAPTION = 0x00C00000
$WS_THICKFRAME = 0x00040000
$WS_EX_TOPMOST = 0x00000008

$style = [MaidongWin]::GetWindowLong($hwnd, $GWL_STYLE)
[MaidongWin]::SetWindowLong($hwnd, $GWL_STYLE, $style -band (-bnot ($WS_CAPTION -bor $WS_THICKFRAME))) | Out-Null

# 標題列與邊框的實際尺寸不再用猜的 —— 先量視窗與客戶區的差，
# 再把視窗裁成「只剩客戶區」（SetWindowRgn），邊框就不會被畫出來。
$dpi = [MaidongWin]::GetDpiForWindow($hwnd)
if (-not $dpi) { $dpi = 96 }
# $barPx 已在上面定義

$SWP_FRAMECHANGED = 0x0020
$SWP_SHOWWINDOW = 0x0040
$SWP_NOACTIVATE = 0x0010
$HWND_TOPMOST = [IntPtr](-2)   # -2 = NOTOPMOST：影片視窗會蓋住底部那條 7px 邊框
$flags = ($SWP_FRAMECHANGED -bor $SWP_SHOWWINDOW -bor $SWP_NOACTIVATE)

$DWM_CORNER = 33
$DWM_BORDER = 34
$noRound = 1
$noBorder = [int]0x00000000   # 跟狀態列一樣的黑；COLOR_NONE 在這台機器上不生效

# 先用暫定尺寸擺好，讓視窗完成建立
[MaidongWin]::SetWindowPos($hwnd, $HWND_TOPMOST, $winX, $winY, $winW, ($barPx + 60), $flags) | Out-Null
Start-Sleep -Milliseconds 400

# 量：客戶區相對視窗的偏移與大小
$wr = New-Object MaidongWin+RECT
$cr = New-Object MaidongWin+RECT
$pt = New-Object MaidongWin+POINT
[MaidongWin]::GetWindowRect($hwnd, [ref]$wr) | Out-Null
[MaidongWin]::GetClientRect($hwnd, [ref]$cr) | Out-Null
[MaidongWin]::ClientToScreen($hwnd, [ref]$pt) | Out-Null
$leftInset = $pt.X - $wr.Left
$topInset = $pt.Y - $wr.Top
$clientW = $cr.Right - $cr.Left
$clientH = $cr.Bottom - $cr.Top
$rightInset = ($wr.Right - $wr.Left) - $leftInset - $clientW
$bottomInset = ($wr.Bottom - $wr.Top) - $topInset - $clientH

# Chromium 的 app 視窗會在**客戶區裡面**再畫一條標題列（≈28 CSS px），
# 它不是 Windows 的 WS_CAPTION，所以 GetClientRect 量不到（topInset 會是 0）。
# 做法：整個視窗往上推一個標題列的高度，讓那條被推到螢幕外。
$titleH = [int][math]::Round(28 * ($dpi / 96.0))
Write-Host "[control-bar] insets L=$leftInset T=$topInset R=$rightInset B=$bottomInset client=${clientW}x${clientH} titleH=$titleH"

# 視窗尺寸 = 標題列 + 剛好 barPx 高的內容量 + 底部邊框；位置對齊讓內容從 (winX,winY) 開始
$winW = $areaW + $leftInset + $rightInset
$winH = $titleH + $barPx + $bottomInset
$finalX = $winX - $leftInset
$finalY = $winY - $titleH

# 裁切區域：只保留「標題列以下、barPx 高」那塊（視窗座標）。
# 這樣底部的視窗邊框完全不會被畫出來，影片從 winY+barPx 直接接上。
$contentW = $winW - $leftInset - $rightInset

# 置頂與 DWM 屬性都要「設定後再驗證」，太早設定會不生效（視窗還沒完全建立）。
# 每次都用新的 region 手柄（SetWindowRgn 會接管手柄，重用同一個會失敗）。
for ($i = 0; $i -lt 6; $i++) {
  [MaidongWin]::SetWindowPos($hwnd, $HWND_TOPMOST, $finalX, $finalY, $winW, $winH, $flags) | Out-Null
  $r = [MaidongWin]::CreateRectRgn($leftInset, $titleH, ($leftInset + $contentW), ($titleH + $barPx))
  [MaidongWin]::SetWindowRgn($hwnd, $r, $true) | Out-Null
  [MaidongWin]::DwmSetWindowAttribute($hwnd, $DWM_CORNER, [ref]$noRound, 4) | Out-Null
  [MaidongWin]::DwmSetWindowAttribute($hwnd, $DWM_BORDER, [ref]$noBorder, 4) | Out-Null
  Start-Sleep -Milliseconds 150
  $ex = [MaidongWin]::GetWindowLong($hwnd, $GWL_EXSTYLE)
}
$ex = [MaidongWin]::GetWindowLong($hwnd, $GWL_EXSTYLE)
$topmost = [bool]($ex -band $WS_EX_TOPMOST)

# 設成工具視窗，不出現在工作列與 Alt+Tab
$WS_EX_TOOLWINDOW = 0x00000080
[MaidongWin]::SetWindowLong($hwnd, $GWL_EXSTYLE, $ex -bor $WS_EX_TOOLWINDOW) | Out-Null

# 把瀏覽器行程的 PID 寫下來，關機時後端直接殺這個 PID（比用視窗標題比對可靠）
try {
  [System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'bar.pid'), [string]$proc.Id)} catch {
  Write-Host "[control-bar] writing bar.pid failed: $($_.Exception.Message)"
}

# 把 mpv 視窗擺到狀態列下方、鋪滿剩下的工作區。
# 不在 Node 那邊算：Node 拿到的螢幕尺寸會被 DPI 虛擬化（實測 1920x1020 變成 1536x816），
# 這裡跟狀態列同一個行程環境，座標才是實體像素。
$videoTop = $videoY
# $videoH 已在上面算好
for ($i = 0; $i -lt 20; $i++) {
  $mpvProc = Get-Process mpv -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($mpvProc -and $mpvProc.MainWindowHandle -ne [IntPtr]::Zero) {
    [MaidongWin]::SetWindowPos($mpvProc.MainWindowHandle, [IntPtr](-1),
      $videoX, $videoTop, $videoW, $videoH, 0x0040) | Out-Null
    Write-Host "[control-bar] mpv window -> ($videoX,$videoTop) ${videoW}x${videoH}"
    break
  }
  Start-Sleep -Milliseconds 250
}

Write-Host "[control-bar] ${winW}x$barPx (bar $Height, insets $leftInset/$topInset/$rightInset/$bottomInset, dpi $dpi) @ ($finalX,$finalY) topmost=$topmost"
if (-not $topmost) { exit 1 }













