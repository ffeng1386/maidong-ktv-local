@echo off
chcp 65001 >nul
rem 麥動 KTV 電視版卸載腳本：卸載 App + 刪除曲庫 db 與同步記錄
rem 用法：電視盒開 USB/網絡除錯，電腦連住同一網絡，執行 uninstall-tv.bat [電視盒IP]
rem 已下載歌曲（MaidongKTV\songs）唔會刪；要連歌一齊刪，自己手動刪 MaidongKTV 資料夾。

set ADB=adb
where adb >nul 2>nul || set ADB=%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe

if not "%~1"=="" (
  echo 連接電視盒 %~1 ...
  "%ADB%" connect %~1:5555
)

echo 卸載麥動 KTV（com.local.ktv）...
"%ADB%" uninstall com.local.ktv

echo 刪除曲庫 db 與同步記錄...
"%ADB%" shell rm -f /storage/emulated/0/MaidongKTV/database/igeba.db
"%ADB%" shell rm -f /storage/emulated/0/MaidongKTV/database/igeba.db.bak
"%ADB%" shell rm -f /storage/emulated/0/MaidongKTV/database/db_version.txt
"%ADB%" shell rm -f /storage/emulated/0/MaidongKTV/database/db_sync_at.txt
"%ADB%" shell rm -f /storage/emulated/0/Android/data/com.local.ktv/files/MaidongKTV/database/igeba.db
"%ADB%" shell rm -f /storage/emulated/0/Android/data/com.local.ktv/files/MaidongKTV/database/db_version.txt
"%ADB%" shell rm -f /storage/emulated/0/Android/data/com.local.ktv/files/MaidongKTV/database/db_sync_at.txt

echo 完成。已下載歌曲保留喺 MaidongKTV\songs。
pause
