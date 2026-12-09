# 用「手機大小」的視窗打開手機點歌頁，位置固定在螢幕右上角。
# 由 server.js 的 POST /api/v1/open-phone 呼叫。
#
# 行為：
#   1. 有存過上次的位置/大小（config.json 的 phoneX/phoneY/phoneW/phoneH）就直接沿用
#   2. 沒有就開在螢幕右上角、內容區 phoneWidth x phoneHeight
#   3. 之後每秒追蹤視窗矩形，使用者拖動或縮放就寫回 config.json，下次照這個開
param([int]$Width = 0, [int]$Height = 0)

Add-Type -AssemblyName System.Windows.Forms

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MaidongPhoneWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
}
'@

[MaidongPhoneWin]::SetProcessDPIAware() | Out-Null

$root = $PSScriptRoot
$cfgPath = Join-Path $root 'config.json'
function Read-Config {
  if (-not (Test-Path $cfgPath)) { return $null }
  try { return Get-Content $cfgPath -Raw | ConvertFrom-Json } catch { return $null }
}
$cfg = Read-Config

if (-not $Width) { $Width = if ($cfg -and $cfg.phoneWidth) { [int]$cfg.phoneWidth } else { 480 } }
if (-not $Height) { $Height = if ($cfg -and $cfg.phoneHeight) { [int]$cfg.phoneHeight } else { 800 } }
$barPx = if ($cfg -and $null -ne $cfg.barHeight) { [int]$cfg.barHeight } else { 48 }
$margin = 12
$topMargin = if ($cfg -and $cfg.phoneTopMargin) { [int]$cfg.phoneTopMargin } else { 32 }

# 手機網址：優先用後端算好的（跟狀態列顯示的一致）
$url = 'http://127.0.0.1:8765/'
try {
  $info = Invoke-RestMethod -Uri 'http://127.0.0.1:8765/api/v1/server' -TimeoutSec 5
  if ($info -and $info.phoneUrl) { $url = [string]$info.phoneUrl }
} catch { }

$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea

# 上次存下來的位置/大小（視窗矩形，實體像素）
$saved = $null
if ($cfg -and $null -ne $cfg.phoneW -and "$($cfg.phoneW)" -ne '' -and $null -ne $cfg.phoneH -and "$($cfg.phoneH)" -ne '') {
  $saved = @{
    X = [int]$cfg.phoneX; Y = [int]$cfg.phoneY
    W = [int]$cfg.phoneW; H = [int]$cfg.phoneH
  }
}

$browsers = @(
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ }
$browser = $browsers | Select-Object -First 1
if (-not $browser) {
  Start-Process $url
  Write-Host '[open-phone] Edge/Chrome not found, opened with default browser'
  exit 0
}

# 固定用自己的 profile（每次新的會讓 Edge 每次跳「同步您的瀏覽資料」）
$profile = Join-Path $env:LOCALAPPDATA 'MaidongKTV\phone-profile'
New-Item -ItemType Directory -Force -Path $profile | Out-Null
# Edge/Chrome 會在 profile 裡留 Singleton* 鎖；上次視窗關掉後鎖沒清，
# 下一次啟動就會「把 URL 轉給那個不存在的實例」然後自己結束（看起來像打不開）。
foreach ($lock in 'SingletonLock', 'SingletonSocket', 'SingletonCookie') {
  $lockPath = Join-Path $profile $lock
  if (Test-Path $lockPath) { try { Remove-Item $lockPath -Force -Recurse -ErrorAction SilentlyContinue } catch { } }
}

$proc = Start-Process -FilePath $browser -ArgumentList @(
  "--app=$url",
  "--user-data-dir=$profile",
  '--force-device-scale-factor=1',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-sync',
  '--disable-features=Translate,msImplicitSignin,msEdgeIdentitySidebar'
) -PassThru

# 等視窗出現（最多 10 秒）
$hwnd = [IntPtr]::Zero
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  $p = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
  if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) { $hwnd = $p.MainWindowHandle; break }
  $byTitle = Get-Process msedge,chrome -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -like '*手机点歌*' } | Select-Object -First 1
  if ($byTitle) { $hwnd = $byTitle.MainWindowHandle; break }
}
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Host '[open-phone] 等不到視窗，已用預設大小開啟'
  exit 1
}

$wr = New-Object MaidongPhoneWin+RECT
$cr = New-Object MaidongPhoneWin+RECT

if ($saved) {
  # 沿用上次的位置與大小（連框一起，直接照存下來的視窗矩形）
  [MaidongPhoneWin]::SetWindowPos($hwnd, [IntPtr]::Zero, $saved.X, $saved.Y, $saved.W, $saved.H, 0x0040) | Out-Null
  Start-Sleep -Milliseconds 300
  [MaidongPhoneWin]::GetClientRect($hwnd, [ref]$cr) | Out-Null
  Write-Host ("[open-phone] restored window at ({0},{1}) {2}x{3} (content {4}x{5}) -> {6}" -f `
    $saved.X, $saved.Y, $saved.W, $saved.H, ($cr.Right - $cr.Left), ($cr.Bottom - $cr.Top), $url)
} else {
  # 預設：右上角，內容區剛好 $Width x $Height
  $targetX = $area.X + $area.Width - $Width - $margin
  $targetY = $area.Y + $barPx + $topMargin
  [MaidongPhoneWin]::SetWindowPos($hwnd, [IntPtr]::Zero, $targetX, $targetY, $Width, $Height, 0x0040) | Out-Null
  Start-Sleep -Milliseconds 300
  [MaidongPhoneWin]::GetWindowRect($hwnd, [ref]$wr) | Out-Null
  [MaidongPhoneWin]::GetClientRect($hwnd, [ref]$cr) | Out-Null
  $frameW = ($wr.Right - $wr.Left) - ($cr.Right - $cr.Left)
  $frameH = ($wr.Bottom - $wr.Top) - ($cr.Bottom - $cr.Top)
  $winW = $Width + $frameW
  $winH = $Height + $frameH
  $x2 = $area.X + $area.Width - $winW - $margin
  [MaidongPhoneWin]::SetWindowPos($hwnd, [IntPtr]::Zero, $x2, $targetY, $winW, $winH, 0x0040) | Out-Null
  Start-Sleep -Milliseconds 200
  [MaidongPhoneWin]::GetClientRect($hwnd, [ref]$cr) | Out-Null
  Write-Host ("[open-phone] content {0}x{1} (frame +{2}+{3}) @ ({4},{5}) -> {6}" -f `
    ($cr.Right - $cr.Left), ($cr.Bottom - $cr.Top), $frameW, $frameH, $x2, $targetY, $url)
}

# ── 追蹤：使用者拖動/縮放就寫回 config.json ─────────────────────────────
function Save-Rect([int]$x, [int]$y, [int]$w, [int]$h) {
  $current = Read-Config
  if (-not $current) { return }
  $current | Add-Member -NotePropertyName phoneX -NotePropertyValue $x -Force
  $current | Add-Member -NotePropertyName phoneY -NotePropertyValue $y -Force
  $current | Add-Member -NotePropertyName phoneW -NotePropertyValue $w -Force
  $current | Add-Member -NotePropertyName phoneH -NotePropertyValue $h -Force
  try {
    $json = $current | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText($cfgPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
}

$lastKey = ''
while ($true) {
  Start-Sleep -Milliseconds 1000
  $proc = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
  if (-not $proc) { break }               # 視窗關了 → 結束追蹤
  $h = $proc.MainWindowHandle
  if ($h -eq [IntPtr]::Zero) { continue }
  [MaidongPhoneWin]::GetWindowRect($h, [ref]$wr) | Out-Null
  $x = $wr.Left; $y = $wr.Top
  $w = $wr.Right - $wr.Left; $hh = $wr.Bottom - $wr.Top
  if ($w -le 0 -or $hh -le 0) { continue }
  $key = "$x,$y,$w,$hh"
  if ($key -ne $lastKey) {
    $lastKey = $key
    Save-Rect $x $y $w $hh
  }
}
exit 0

