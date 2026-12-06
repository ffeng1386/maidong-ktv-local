# 把控制列開成「貼在螢幕底部、無標題列、永遠置頂」的小視窗。
# 由 launch.ps1 呼叫（在 mpv/VLC 原生播放模式下使用）。
param([int]$Height = 0)

# 沒指定就以 config.json 的 barHeight 為準（跟 server.js 算影片區時用的值一致）
if (-not $Height) {
  $cfgPath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'config.json'
  if (Test-Path $cfgPath) {
    try {
      $cfgHeight = (Get-Content $cfgPath -Raw | ConvertFrom-Json).barHeight
      if ($cfgHeight -ne $null) { $Height = [int]$cfgHeight }
    } catch { }
  }
}
if (-not $Height) { $Height = 48 }

Add-Type -AssemblyName System.Windows.Forms

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MaidongWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int index, int value);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int value, int size);
}
'@

[MaidongWin]::SetProcessDPIAware() | Out-Null

$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$winW = $bounds.Width
# 狀態列貼在螢幕**最上面**（下面那條通常要留給視窗本身的工作列）
$winX = $bounds.X
$winY = $bounds.Y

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

# Edge 的 app 視窗會自己畫一條標題列（約 27 CSS px），它不吃 WS_CAPTION，
# 所以把整個視窗往上移、讓那條被推到螢幕外，只露出真正的控制列。
# $Height 是 CSS px（= bar.html 的版面高度），要換算成實體像素。
$dpi = [MaidongWin]::GetDpiForWindow($hwnd)
if (-not $dpi) { $dpi = 96 }
$scale = $dpi / 96.0
$barPx = [int]$Height
$frameH = [int][math]::Round(27 * $scale)
$winH = $barPx + $frameH

$SWP_FRAMECHANGED = 0x0020
$SWP_SHOWWINDOW = 0x0040
$SWP_NOACTIVATE = 0x0010
$HWND_TOPMOST = [IntPtr](-1)
$flags = ($SWP_FRAMECHANGED -bor $SWP_SHOWWINDOW -bor $SWP_NOACTIVATE)

$DWM_CORNER = 33
$DWM_BORDER = 34
$noRound = 1
$noBorder = [int]0x00000000   # 跟狀態列一樣的黑；COLOR_NONE 在這台機器上不生效

# 置頂與 DWM 屬性都要「設定後再驗證」，太早設定會不生效（視窗還沒完全建立）。
# 不管有沒有置頂成功都套用幾次，DWM 的圓角／邊框屬性常常第一次不生效。
for ($i = 0; $i -lt 6; $i++) {
  [MaidongWin]::SetWindowPos($hwnd, $HWND_TOPMOST, $winX, ($winY - $frameH), $winW, $winH, $flags) | Out-Null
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
  [System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'bar.pid'), [string]$proc.Id)
} catch {
  Write-Host "[control-bar] writing bar.pid failed: $($_.Exception.Message)"
}

Write-Host "[control-bar] ${winW}x$barPx (css $Height, frame $frameH, dpi $dpi) @ ($winX,$winY) topmost=$topmost"
if (-not $topmost) { exit 1 }











