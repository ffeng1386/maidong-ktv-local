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

rem 需要系統安裝的 Node.js（官方安裝程式會一併建立防火牆規則）；沒有的話引導去官網下載
set "NODE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE set "NODE=%%I"
if not defined NODE (
  echo [ERROR] Node.js not found.
  echo.
  echo   Download the LTS build from the official site and install it:
  echo       https://nodejs.org/
  echo.
  echo   Then run start.bat again.
  echo.
  start "" https://nodejs.org/
  pause
  exit /b 1
)
echo [1/3] Node: %NODE%
"%NODE%" --version
rem 雲端曲庫需要 node:sqlite（Node 23.4+ 內建）；舊版 Node 只影響雲端，本機播放照常
"%NODE%" -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 (
  echo [WARN] This Node.js cannot load node:sqlite - cloud library will be DISABLED.
  echo        Local playback still works. Install Node.js 24 LTS for cloud features.
  echo.
)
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
