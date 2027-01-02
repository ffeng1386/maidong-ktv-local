#!/bin/sh
# 麥動 KTV 電視版卸載腳本（Mac/Linux/Termux 用，經 adb 連電視盒）
# 用法：./uninstall-tv.sh [電視盒IP]
# 已下載歌曲（MaidongKTV/songs）唔會刪。
set -e
if [ -n "$1" ]; then
  echo "連接電視盒 $1 ..."
  adb connect "$1:5555"
fi
echo "卸載麥動 KTV（com.local.ktv）..."
adb uninstall com.local.ktv || true
echo "刪除曲庫 db 與同步記錄..."
for f in \
  /storage/emulated/0/MaidongKTV/database/igeba.db \
  /storage/emulated/0/MaidongKTV/database/igeba.db.bak \
  /storage/emulated/0/MaidongKTV/database/db_version.txt \
  /storage/emulated/0/MaidongKTV/database/db_sync_at.txt \
  /storage/emulated/0/Android/data/com.local.ktv/files/MaidongKTV/database/igeba.db \
  /storage/emulated/0/Android/data/com.local.ktv/files/MaidongKTV/database/db_version.txt \
  /storage/emulated/0/Android/data/com.local.ktv/files/MaidongKTV/database/db_sync_at.txt
do
  adb shell rm -f "$f"
done
echo "完成。已下載歌曲保留喺 MaidongKTV/songs。"
