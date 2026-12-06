# 等後端就緒，依播放模式決定要開哪種視窗：
#   mpv / vlc → 底部置頂控制列（control-bar.ps1），畫面由播放器全螢幕負責
#   browser   → Edge kiosk 全螢幕播放頁（open-player.bat）
param([int]$TimeoutSeconds = 40)

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$mode = $null
while ((Get-Date) -lt $deadline) {
  try {
    $info = Invoke-RestMethod -Uri 'http://127.0.0.1:8765/api/v1/server' -TimeoutSec 2
    if ($info -and $info.ok) { $mode = $info.mode; break }
  } catch { Start-Sleep -Milliseconds 500 }
}

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $mode) {
  Write-Host '[launch] backend not responding; opening default page'
  Start-Process -FilePath 'http://localhost:8765/tv'
  exit 0
}

Write-Host "[launch] player mode = $mode"
if ($mode -eq 'browser') {
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', (Join-Path $dir 'open-player.bat') -WindowStyle Hidden
} else {
  & (Join-Path $dir 'control-bar.ps1')
}

