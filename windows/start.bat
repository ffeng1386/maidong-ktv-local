@echo off
rem 用 UTF-8 顯示中文，否則 cmd 會用 ANSI 讀這個檔案、中文全變亂碼
chcp 65001 >nul 2>nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ============================================
echo   Maidong KTV - Windows player
echo ============================================
echo Folder: %~dp0
echo.

rem 先用系統的 node（防火牆允許規則是綁執行檔路徑的，換成內附的 runtime\node.exe 等於新程式，內網會被擋）
set "NODE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE set "NODE=%%I"
if not defined NODE (
  if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
)
if not defined NODE (
  echo [INFO] node.exe not found - trying to install it automatically...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-node.ps1"
  if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
)
if not defined NODE (
  echo [ERROR] node.exe still missing. Install Node.js 22+: https://nodejs.org/
  echo.
  pause
  exit /b 1
)
echo [1/3] Node: %NODE%
"%NODE%" --version
echo.

if not exist "config.json" (
  if exist "config.example.json" copy /y "config.example.json" "config.json" >nul
  echo [INFO] config.json created. Set libraryRoots to your songs folder.
)

rem 先看看 8765 有沒有被別人占用
netstat -ano | findstr /R /C:":8765 .*LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo [WARN] port 8765 is already in use; the player may fail to start.
  netstat -ano | findstr ":8765"
  echo.
)

echo [2/3] opening player window (status bar for mpv/VLC, fullscreen page for browser)
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch.ps1"
echo [3/3] starting backend... keep this window open; closing it stops the player.
echo       the phone URL is printed below.
echo.
"%NODE%" server.js
echo.
echo ============================================
echo   Player stopped.
echo   If you see an error above, screenshot this window.
echo ============================================
pause
