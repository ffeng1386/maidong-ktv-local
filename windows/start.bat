@echo off
rem Maidong KTV - Windows 播放端啟動腳本
rem 1) 啟動 Node 後端 (http://localhost:8765)
rem 2) 用 Edge Kiosk 全螢幕打開播放頁 /tv
setlocal enabledelayedexpansion
cd /d "%~dp0"

rem 優先用資料夾內附的 node（免安裝版），沒有才找系統的
set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)
if not defined NODE (
  echo [錯誤] 找不到 node.exe，請先安裝 Node.js 22 以上版本: https://nodejs.org/
  pause
  exit /b 1
)

if not exist "config.json" (
  if exist "config.example.json" copy /y "config.example.json" "config.json" >nul
  echo.
  echo ============================================================
  echo  第一次啟動：已建立 config.json
  echo  請用記事本把 libraryRoots 改成放歌的磁碟路徑，例如：
  echo      "libraryRoots": ["D:\\KTV\\songs"]
  echo  改好後再雙擊 start.bat。
  echo ============================================================
  start "" notepad "config.json"
  pause
  exit /b 0
)

echo 啟動 Maidong KTV 後端...
start "Maidong KTV Server" cmd /c ""!NODE!" server.js"

rem 等後端起來
timeout /t 2 /nobreak >nul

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

if not defined BROWSER (
  echo [提示] 找不到 Edge/Chrome，請手動用瀏覽器打開 http://localhost:8765/tv
  start "" http://localhost:8765/tv
  exit /b 0
)

start "" "!BROWSER!" --kiosk "http://localhost:8765/tv" ^
  --autoplay-policy=no-user-gesture-required ^
  --disable-features=Translate,msEdgeTranslate --no-first-run --disable-session-crashed-bubble

echo.
echo 手機點歌：手機連同一個 Wi-Fi，打開上面視窗顯示的區網網址（例如 http://192.168.1.x:8765/）
echo 關閉播放端：直接關掉 Edge 視窗與 "Maidong KTV Server" 視窗。
endlocal
