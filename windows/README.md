# Maidong KTV — Windows 播放端

Android 電視盒的替代方案：**播放器搬到 Windows**，後端（HTTP API）與手機點歌頁一起搬過來，
所以手機點歌臺的操作方式完全不變。

- 手機點歌頁：`http://<這台電腦的區網 IP>:8765/`
- 電腦播放頁：`http://localhost:8765/tv`（全螢幕播放，`start.bat` 會自動開）

不需要 mpv / VLC，播放交給瀏覽器（Edge / Chrome 的 HTML5 `<video>`）。

---

## 一、搬到另一台電腦（建議流程）

**最省事**：直接下載 Release 裡的 `maidong-ktv-windows-v0.1.zip`，解壓到要跑的機器，
把歌丟進 `songs\`（或改 `config.json` 指向大磁碟），雙擊 `start.bat` 即可。
zip 內已附免安裝的 `runtime\node.exe`，**不必先裝 Node.js**。

想自己從原始碼跑，才需要以下步驟：

1. **安裝 Node.js LTS**（22 以上）：<https://nodejs.org/>
   - 安裝時保持預設選項即可；裝完開一個新的 cmd 視窗打 `node -v` 確認。
2. **複製整個 `windows` 資料夾**到新電腦（例如 `D:\MaidongKTV\windows`）。
   - 不要複製 `config.json`、`data\`（那是這台機器的設定與佇列），
     第一次啟動會自動用 `config.example.json` 生成。
3. **把歌放進大容量的磁碟**，例如 `D:\KTV\songs\`（可再分子資料夾：`国语\`、`粤语\`…）。
4. **編輯 `config.json`** 的 `libraryRoots`：

   ```json
   {
     "port": 8765,
     "libraryRoots": ["D:\\KTV\\songs", "E:\\MV\\國語"],
     "extraRoots": [],
     "dataDir": "data",
     "openBrowser": true
   }
   ```

   - 可以放多個根目錄（不同磁碟、外接硬碟、NAS 的 UNC 路徑如 `\\\\192.168.1.129\\NAS\\Video\\Maidong` 都行）。
   - JSON 裡的反斜線要寫成 `\\`。
   - 相對路徑會以程式所在資料夾為基準。
5. **雙擊 `start.bat`**：會啟動後端並用 Edge 開全螢幕播放頁。
6. 手機連同一個 Wi-Fi，打開 cmd 視窗顯示的 `http://192.168.x.x:8765/` 就能點歌。

## 二、播放引擎（mpv / VLC / 瀏覽器）

`config.json` 的 `player` 決定怎麼播：

- **`"auto"`（預設）**：找得到 mpv 就用 mpv，否則用 VLC，都沒有才退回瀏覽器
- **`"mpv"`**：把 `mpv.exe` 放進 `windows\mpv\`（或設 `mpvPath`）。功能最完整：
  可切音軌（`aid`）、可用**外部 MP3 伴奏**（`audio-file`）、幾乎所有容器/編碼都能吃
- **`"vlc"`**：把 VLC 裝在預設路徑，或整個 VLC 資料夾放進 `windows\vlc\`。
  可切音軌；外部 MP3 伴奏需 mpv
- **`"browser"`**：不用外部程式，`/tv` 頁用 HTML5 `<video>` 播（限制最多：不能切音軌）

> 老 CPU 注意：新版 mpv（shinchiro build）在 Athlon 64 X2 這類 CPU 上會卡在啟動，
> 這種機器請用 `"player": "vlc"`。

### 原唱 / 伴唱切換

1. **雙音軌檔案**（同一 mp4 裡兩條音軌）：`player` 是 mpv 或 VLC 時，手機按「原唱／伴唱」
   會切 `aid` / `audio_track`；`config.json` 可用 `audioTrackOriginal` / `audioTrackAccompany`
   覆蓋預設的 1 / 2。
2. **外部 MP3 伴奏**：把伴奏放在影片旁邊，**同檔名**：

   ```
   songs\張天賦 - 至少相擁沒錯.mp4   ← 影片（原唱）
   songs\張天賦 - 至少相擁沒錯.mp3   ← 伴奏
   ```

   播放時選「伴唱」會以 `audio-file` 疊上 MP3（需 mpv）；選「原唱」則播影片原本的音軌。

## 三、歌的命名規則

`歌手 - 歌名.mp4`（中間是「空格-空格」）。例如：

- `周杰倫 - 紅顏如霜.mp4` → 歌手 `周杰倫`、歌名 `紅顏如霜`
- 子資料夾名稱含 `国语` / `粤语` / `英语` / `日语` / `韩语` 會自動標註語言
- 沒有 ` - ` 的檔案整段當歌名，歌手留空（仍可搜尋）

支援 `.mp4 .mkv .avi .mov .m4v .mp3 .flac .wav`。

> 相容性提醒：瀏覽器播放依賴系統解碼器，**H.264 的 mp4 最穩**。
> 部分 `.mkv`（H.265/HEVC 或特殊音軌）在 Edge/Chrome 可能只有聲音或無法播放；
> 遇到就先把檔案轉成 H.264 mp4。

## 四、日常操作

- 新增或刪除歌之後：重開 `start.bat`，或 `curl -X POST http://localhost:8765/api/v1/library/rescan`
- 播放頁快捷鍵：`空白`＝暫停/繼續、`N`＝下一首、`F`＝全螢幕
- 佇列、音量、等化器設定存在 `data\state.json`
- 手機點歌頁與 Android 版共用，介面 100% 相同

## 五、目前限制

- 外部 MP3 伴奏只有 mpv 模式支援；VLC 只能切檔內音軌
- **只支援本地歌曲**：雲端曲庫（`muse.db` 那 1 GB）與線上取址/解密的流程還沒搬到 Windows，
  `config.json` 的 `museDb` 目前保留未用。
- 麥克風混音、原唱/伴唱切軌、硬體等化器屬於電視盒端功能，Windows 版用系統音量與播放器控制。
- 若要在區網外使用，請自行處理連接埠轉發與安全性（本服務沒有帳號驗證，只適合家用內網）。

## 六、檔案結構

```
windows/
├─ start.bat              # 啟動器（後端 + 全螢幕播放頁）
├─ server.js              # HTTP 服務：靜態頁 + API + 影片串流(Range)
├─ config.example.json    # 設定範本（首次啟動會複製成 config.json）
├─ lib/library.js         # 本地曲庫掃描 / 繁簡搜尋
├─ lib/zh_tw2s.txt        # OpenCC 繁→簡單字表
└─ public/
   ├─ mobile/             # 手機點歌頁（與 Android 版同一份）
   └─ tv.html             # 電腦播放頁
```
