@echo off
setlocal enabledelayedexpansion
rem 等後端起來再開播放頁（由 start.bat 呼叫，不用自己點）
timeout /t 3 /nobreak >nul

set "BROWSER="
for %%P in (
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
) do (
  if not defined BROWSER if exist "%%~P" set "BROWSER=%%~P"
)

if defined BROWSER (
  start "" "!BROWSER!" --kiosk "http://localhost:8765/tv" --autoplay-policy=no-user-gesture-required --disable-features=Translate,msEdgeTranslate --no-first-run --disable-session-crashed-bubble
) else (
  start "" "http://localhost:8765/tv"
)
exit /b 0
