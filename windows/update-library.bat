@echo off
rem Update the cloud library (muse.db): sync -> slim -> counts
rem Double-click this file. It must stay in the same folder as cloud-cli.js.
chcp 65001 >nul 2>nul
setlocal
cd /d "%~dp0"

echo ============================================
echo   Maidong KTV - update cloud library
echo ============================================
echo.

set "NODE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE set "NODE=%%I"
if not defined NODE (
  echo [ERROR] Node.js not found. Install the LTS build from https://nodejs.org/
  echo.
  pause
  exit /b 1
)
echo Node: %NODE%
echo.

echo [1/3] sync   - download latest muse.db (about 440MB, unpacks to about 1GB)
"%NODE%" cloud-cli.js sync
if errorlevel 1 goto failed

echo.
echo [2/3] slim   - drop unused indexes and VACUUM (about 1GB -> 420MB)
"%NODE%" cloud-cli.js slim
if errorlevel 1 goto failed

echo.
echo [3/3] counts - rebuild singer song counts (about 15 seconds)
"%NODE%" cloud-cli.js counts
if errorlevel 1 goto failed

echo.
if exist "data\muse.db" (
  for %%A in ("data\muse.db") do echo muse.db: %%~zA bytes
)
echo ============================================
echo   Done. Close this window and run start.bat.
echo ============================================
echo.
pause
exit /b 0

:failed
echo.
echo ============================================
echo   [ERROR] A step failed. Read the message above.
echo   - sync failed  : check network / disk space (needs about 1.5GB free)
echo   - slim failed  : check free disk space (VACUUM needs room for a copy)
echo   - counts failed: see message above
echo ============================================
echo.
pause
exit /b 1
