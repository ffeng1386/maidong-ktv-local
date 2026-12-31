<p align="center">
  <img src="app/src/main/res/drawable-nodpi/ktv_logo.png" width="132" alt="麦动 KTV Logo">
</p>

<h1 align="center">麦动 KTV · Maidong KTV</h1>

<p align="center"><b>电视大屏当舞台，手机扫码当点歌台 —— 开机即唱的开源 KTV</b></p>

<p align="center">
  <a href="https://github.com/ktv668899/maidong-ktv/releases"><img src="https://img.shields.io/github/v/tag/ktv668899/maidong-ktv?label=release&amp;style=flat-square&amp;color=2f81f7&amp;sort=semver" alt="release"></a>
  <img src="https://img.shields.io/badge/platform-Android%20TV%20%7C%20Mobile-3DDC84?style=flat-square&amp;logo=android&amp;logoColor=white" alt="platform">
  <img src="https://img.shields.io/badge/Android-5.0%2B%20(API%2021)-3DDC84?style=flat-square" alt="minSdk">
  <img src="https://img.shields.io/badge/Kotlin-1.9.22-7F52FF?style=flat-square&amp;logo=kotlin&amp;logoColor=white" alt="kotlin">
  <img src="https://img.shields.io/badge/Gradle-8.13-02303A?style=flat-square&amp;logo=gradle&amp;logoColor=white" alt="gradle">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-学习交流%20%2F%20禁止商用-orange?style=flat-square" alt="license"></a>
</p>

<p align="center">
  <a href="https://github.com/ktv668899/maidong-ktv/stargazers"><img src="https://img.shields.io/github/stars/ktv668899/maidong-ktv?style=flat-square&amp;logo=github&amp;label=stars" alt="stars"></a>
  <a href="https://github.com/ktv668899/maidong-ktv/forks"><img src="https://img.shields.io/github/forks/ktv668899/maidong-ktv?style=flat-square&amp;logo=github&amp;label=forks" alt="forks"></a>
  <a href="https://github.com/ktv668899/maidong-ktv/issues"><img src="https://img.shields.io/github/issues/ktv668899/maidong-ktv?style=flat-square&amp;color=e05d44" alt="issues"></a>
  <img src="https://img.shields.io/github/last-commit/ktv668899/maidong-ktv?style=flat-square&amp;color=6f42c1" alt="last commit">
  <a href="https://gitee.com/weishilong/maidong-ktv"><img src="https://img.shields.io/badge/Gitee-weishilong%2Fmaidong--ktv-C71D23?style=flat-square&amp;logo=gitee&amp;logoColor=white" alt="gitee"></a>
</p>

<p align="center"><i>遥控器点歌 · 手机扫码 · 原伴唱切换 · 边下边唱 · 开源无广告</i></p>

---

## 🎤 这是什么

**麦动 KTV** 是一套跑在 Android TV / 电视盒子 / 横屏一体机上的**本地 KTV 点歌应用**：电视负责出画面与声音，手机扫一下屏幕上的二维码就变成点歌台 —— 不用机顶盒、不用点歌机、不用另买曲库硬盘。

- **电视端**：遥控器方向键 + 确认键走完全程，点歌 → 排队 → 下载 → 播放 → 切歌，全程不碰鼠标。
- **手机端**：同一局域网内打开内置网页，搜歌、点歌、置顶、切原伴唱、调均衡器，比遥控器打字快十倍。
- **曲库**：接 i歌霸（ige8.net）曲库，约 8.2 万首、4,800 多位歌手，落地到本地 SQLite（`igeba.db`），断网也能翻。**自 v1.5.25 起改用 i歌霸源，不再使用 Muse 曲库 / `muse.db`**：Muse 歌源授权已经关闭（下载接口返回 poison 错档 / 404），旧版 `muse.db` 初始化与同步已移除，旧文件留在磁盘上不读、不删、不覆盖。
- **播放**：i歌霸歌曲为 720p MKV 双音轨（原唱 + 伴唱），用 Android 平台播放器（MediaPlayer）播放与切轨；本地 TS/MP4 仍走 IJK 内核。

一句话：**把「KTV 包厢」搬回客厅，只花一台电视的钱。**

> **先说清楚：这个麦动版本，是基于 i歌霸 Windows 客户端所用曲库与账号体系的 Android 电视版**（非 i歌霸官方 Android 版）。它用的是同一套 i歌霸账号：**必须先下载 i歌霸客户端 / App 并注册账号，才能下载新歌。**
>
> **注册步骤（重要）**：
> 1. 到 [ige8.net](https://www.ige8.net/) 下载 i歌霸客户端 / App。**网站本身没有网页注册 / 登录入口，不要在网站上找注册按钮。**
> 2. 在 i歌霸客户端 / App 里面用**邮箱注册**账号并设置密码（不强制大陆手机号；请用专用密码，不要与重要账号共用）。
> 3. 回到麦动，在**设置**里填入同一个 i歌霸账号和密码登录。
>
> 没有 i歌霸账号时，只能浏览已同步的曲库、播放本地已下载的歌曲，**无法下载新歌**。

> **仓库说明**：主仓在 [Gitee](https://gitee.com/weishilong/maidong-ktv)，本仓库为 GitHub 同步镜像，代码与标签保持对象级一致。
> **内容框架来源**：[gitee.com/yangyachao-X/maidong-ktv](https://gitee.com/yangyachao-X/maidong-ktv) —— 本项目在其界面与功能框架基础上，用 **DSH（DeepSeek Harness）** 重写了内核与数据源（曲库同步、歌曲源接入、设备认证、风控应对、远程日志、广告拦截）。

## 📌 版本说明

- **v1.5.25 起**：基于 i歌霸 Windows 客户端曲库与账号体系的 Android 电视版；须先下载 i歌霸客户端 / App 注册账号，再在麦动设置里登录后下载；曲库 `igeba.db`。
- **v1.5.14 及以前**：Muse 曲库源，因歌源授权关闭（poison / 404）已停用，仅本地已下载歌曲可继续播放。

## ✨ 为什么值得一试

| | |
|---|---|
| 🖥 **双端联动** | 电视出画面，手机点歌；已点 / 已唱 / 正在唱实时同步，多人抢麦不打架 |
| 🎮 **遥控器优先** | 焦点环、方向键导航、长按快捷操作全链路适配，老人小孩都会用 |
| ⏱ **边下边唱** | 已下载直接入队；未下载的后台下载，完成后自动接上队列，不打断当前这首歌 |
| 🎚 **原唱 / 伴唱** | 一键切音轨，切换时保留播放进度与暂停状态，不用从头再来 |
| 📚 **i歌霸曲库** | 约 8.2 万首同步到本地 `igeba.db`（SQLite），断网也能翻歌单、看收藏；歌手按地区×类型分 13 类 |
| 🧩 **一份 APK 通吃** | 同时打包 `armeabi-v7a` 与 `arm64-v8a`，老盒子新电视都能装 |

## 🕹 功能总览

### 点歌与检索
- 首页聚合**热门排行、新歌、歌名、歌星、常唱、收藏、分类、本地歌曲**入口。
- 全网检索 + 本地过滤，支持语种筛选、分页浏览、首字母键盘快搜。
- 歌星页按 i歌霸的地区×类型分 13 类（大陆男星/女星/组合、港台男星/女星/组合、欧美男星/女星/组合、日韩男星/女星/组合、神秘歌星），进歌手主页直接看 TA 的全部曲目。
- 支持**批量点歌、置顶、收藏 / 取消收藏**，已点列表可调整顺序。

### 播放与演唱
- i歌霸 MKV 用 Android 平台播放器播放（内置 IJK 无 Vorbis 解码器，播 MKV 会有图无声）；本地 TS/MP4 用 IJK 播放器。小窗与全屏无缝切换，翻页点歌不断流。
- 播放 / 暂停 / 切歌 / 重唱 / 进度拖动，全部遥控器可达。
- **原唱 ↔ 伴唱**实时切换，音轨状态跟随暂停恢复。
- 片头信息、播放提示、暂停常驻提示按大屏观看距离重新排版。
- 内置均衡器，以及画面比例、自动全屏、音画同步等偏好设置。

### 手机点歌（局域网）
- 电视端启动本地 HTTP 服务并生成二维码，手机扫码即用，**无需安装 App**。
- 手机端可搜歌、点歌、切歌、切原伴唱、调均衡器、查看已点队列。
- 与服务端同源，操作结果与电视端界面**实时互相同步**。

### 曲库、账号与下载（i歌霸源）
- **曲库**：i歌霸（ige8.net）全量同步到本地 `igeba.db`，约 8.2 万首、4,800 多位歌手、歌手 13 类；目录 30 天有效，过期或手动同步才重新拉取。**不再使用 Muse 曲库**：`muse.db` 初始化/同步已移除，旧 `muse.db` 文件不读、不删、不覆盖，已下载的本地歌曲保留。
- **账号**：下载歌曲需要登录 i歌霸账号，在**设置**里填写。**ige8.net 网站没有网页注册 / 登录入口**：必须先下载 i歌霸客户端 / App，在客户端 / App 里面用邮箱注册（不强制大陆手机号）并设置密码，再把同一账号密码填入麦动设置；密码在 Android 6.0+ 用 AndroidKeyStore AES-GCM 加密保存。
- **下载**：串行一首一首下（取址 + 下载整单排队，不预取下一首地址），1 MiB 分段、流式落盘保留断点，中途断连自动续传；下载成功自动加入已点队列。
- **已知限制**：
  - i歌霸限速约 **440 KB/s**，一首约 55 MB 的歌大约要下 10 分钟，会员实测同样限速；串行下载，多首点歌要排队等。
  - i歌霸接口是 **HTTP 明文**（HTTPS 接口需要签名，本项目未实现），账号密码在网络上传输不加密，**请用专用密码**，不要与重要账号共用。
  - 本项目接入 i歌霸**未经其官方授权**，接口随时可能变更或关闭；歌曲版权归各版权方所有。
- **应用更新**：以 Release 标签作为版本号，发现更高版本时提示下载安装。
- **远程日志**：异常可上报，便于定位线上设备问题（设置中可关闭）。

> **v1.5.25 正式版**：自本版起曲库与下载改走 i歌霸源（Muse 歌源授权已关闭）。本版同时修了三个队列问题：已唱重复、下载成功未入已点、删歌后仍在自动 loop 名单。

## 🧱 架构一览

```
┌──────────────────────── 电视端 (Android TV) ────────────────────────┐
│  MainActivity ── 焦点 / 导航 / 播放编排                              │
│      ├── SongLibrary · MuseDatabase ── 本地曲库 igeba.db (SQLite)    │
│      ├── SongOkDownloadManager ── 下载队列 · 断点续传 · 边下边唱      │
│      ├── 播放器 ── MKV 平台 MediaPlayer / TS·MP4 IJK · 音轨切换      │
│      └── LocalRemoteServer ── 局域网 HTTP 服务 + 二维码              │
└──────────────┬──────────────────────────────────┬──────────────────┘
               │ i歌霸曲库同步 / 登录取址          │ 局域网扫码
        ┌──────▼────────┐                  ┌──────▼─────────┐
        │ i歌霸 ige8.net │                  │ 手机浏览器      │
        └───────────────┘                  │ (点歌台 / 遥控) │
               │                           └────────────────┘
               │ 下载地址（登录后获取）
        ┌──────▼────────┐
        │ i歌霸文件节点   │──→ 720p MKV 双轨 ──→ 串行断点下载 → 播放
        └───────────────┘
```

## 📥 下载与安装

**方式一：装现成 APK**

到 [Releases](https://github.com/ffeng1386/maidong-ktv-local/releases)下载最新 `.apk`，U 盘拷到电视安装，或用 adb：

```bash
adb connect 192.168.1.x:5555            # 电视需先开启「网络调试」
adb install -r maidong-ktv-release.apk
```

**方式二：自己编译源码** —— 见下一节。

> 首次启动需联网同步 i歌霸曲库到 `igeba.db`（约 8.2 万首分页拉取，视网络可能要几分钟）；之后断网也能浏览已同步的歌单。**下载歌曲前必须先有 i歌霸账号**：到 ige8.net 下载 i歌霸客户端 / App（网站没有网页注册入口），在客户端 / App 里用邮箱注册，再到麦动设置里填同一账号密码登录。

## 🔧 从源码编译

### 环境要求

| 项目 | 要求 |
|---|---|
| JDK | OpenJDK **17** |
| Android SDK | `compileSdk 35` · `minSdk 21` · `targetSdk 25` |
| Gradle | 使用仓库自带 wrapper（**8.13**），无需单独安装 |
| 系统 | Linux / macOS / Windows 命令行均可 |

```bash
export ANDROID_HOME=/path/to/android-sdk
export ANDROID_SDK_ROOT=$ANDROID_HOME
yes | sdkmanager --licenses > /dev/null
sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"
```

### 配置签名

`app/build.gradle` 默认读取**仓库上一级目录**的密钥文件：

```groovy
storeFile file("../../ktv_keystore.jks")
storePassword "123456"
keyAlias "ktv"
keyPassword "123456"
```

没有密钥就自己生成一份，或临时把 `signingConfigs.release` 换成 `signingConfigs.debug`：

```bash
keytool -genkeypair -v -keystore ../ktv_keystore.jks \
  -alias ktv -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass 123456 -keypass 123456 \
  -dname "CN=Maidong KTV, OU=Dev, O=Maidong, L=Beijing, ST=Beijing, C=CN"
```

### 编译与安装

```bash
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64   # 按本机实际路径调整
./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

产物为已签名 release APK，内含 `armeabi-v7a` 与 `arm64-v8a` 双 ABI。

## 📁 目录结构

```
maidong-ktv/
├── app/
│   ├── src/main/java/com/local/ktv/
│   │   ├── MainActivity.kt            # 主界面 / 播放 / 下载编排
│   │   ├── IgebaApiClient.kt          # i歌霸接口（搜索/登录/取址）
│   │   ├── IgebaAccount.kt            # i歌霸账号（设置登录、加密保存）
│   │   ├── IgebaCatalogSync.kt        # i歌霸曲库全量同步 → igeba.db
│   │   ├── MuseDatabase.kt            # 曲库访问（SQLite，读 igeba.db）
│   │   ├── SongOkDownloadManager.kt   # 下载队列 · 断点续传
│   │   ├── LocalRemoteServer.kt       # 手机点歌 HTTP 服务
│   │   ├── KtvJsBridge.kt             # JS 桥（HTTP / RSA / 热更新）
│   │   └── player/                    # IJK 播放器封装 · 音轨切换
│   ├── src/main/assets/mobile/        # 手机点歌页（HTML / CSS / JS）
│   ├── src/main/jniLibs/              # IJK 双 ABI so
│   └── src/main/res/                  # 资源 / 证书
├── tools/                             # 辅助脚本
└── build.gradle / settings.gradle / gradlew
```

## ❓ 常见问题

| 现象 | 处理 |
|---|---|
| 曲库同步失败 / 很慢 | 首次要分页拉约 8.2 万首，慢是正常的；确认电视能访问 `app.ige8.net`，设置页可手动重新同步或重置曲库（只删 `igeba.db`） |
| 在 ige8.net 网站找不到注册入口 | 网站没有网页注册 / 登录入口；先下载 i歌霸客户端 / App，在客户端 / App 里用邮箱注册，再把同一账号密码填入麦动设置 |
| 下载失败 / 拿不到下载地址 | 先确认设置里 i歌霸账号已登录（账号须先在 i歌霸客户端 / App 里注册）；地址会过期，App 会自动重新取址续传，错误信息会带阶段与 HTTP 状态码 |
| 下载很慢 | i歌霸限速约 440 KB/s，一首约 10 分钟，会员实测同样限速；串行下载，多首要排队 |
| MKV 有图无声 | i歌霸 MKV 是 Vorbis 双音轨，内置 IJK 无 Vorbis 解码器；本版已改用 Android 平台播放器播 MKV，若仍无声请反馈机型与 Android 版本 |
| 安装报 `NO_MATCHING_ABIS` | 用的是裁剪过 ABI 的包；本项目已同时打包 v7a 与 arm64 |
| 想改签名 / 精简 ABI | 编辑 `app/build.gradle` 的 `signingConfigs` 与 `ndk.abiFilters` 后重编 |

## 🔧 本仓库的改动（ffeng1386 fork）

基于官方 v1.5.10，手机点歌台与检索相关的改动：

- **手机点歌台新增「本地」分页**：直接列出并搜索已推送到电视的本地歌曲（`GET /api/v1/songs?scope=local`，回传 `localCount`）
- **搜索繁简通吃**：关键词自动繁→简后再查曲库（i歌霸目录为简体），本地档名则双向宽松比对（OpenCC 单字表，3,221 对）
- **搜索本地优先**：`scope=all` 时本地命中排在云端结果前面，分页正确
- **歌手搜索性能**：原本对约 60 万首歌逐首做 `EXISTS` 子查询（实测 63 秒/次），改为先在 `singers` 表取歌手 id 再用 `singer_id IN (...)` 反查（实测 < 1 秒）
- **Google TV 主画面 banner**：原本 `android:banner` 只是一层深色渐层，主画面显示为空白黑块；改为含图示与名称的 640×360 banner

### 安装注意（重要）

本 fork **使用自建签名**，与官方发行版签名不同：

- 已安装官方版的设备请**先卸载**（电视上卸载，或 `adb uninstall com.local.ktv`），再安装本版本
- `/sdcard/MaidongKTV/` 下的 `state.json`、已下载/已推送的歌曲**不会被删除**；旧版 `muse.db` 也不读、不删、不覆盖（v1.5.25 起改用 `igeba.db`，首次启动会重新同步 i歌霸曲库）
- 之后本 fork 的更新可直接覆盖安装，无需再次卸载

## 💻 Windows 播放端（可選）

除了 Android 電視盒，本 fork 另外附了一份 **Windows 播放端**（`windows/`）：

- 播放交給 **mpv（建議）／ VLC（備援）**，都沒有才退回瀏覽器 `<video>`
- **後端 API 與手機點歌頁一起搬過去**，手機點歌臺操作完全不變、同一個網址
- 畫面是「**頂部狀態列 + 16:9 影片區**」：歌曲資訊、播放控制、原唱/伴唱、音量、
  佇列數量、手機點歌網址都在那條狀態列上
- **切歌／公放與 Android 版一致**：最後一首按切歌會進公放（隨機本地歌）；
  公放歌曲不進已點清單；點歌會立刻打斷公放
- **原唱／伴唱切換不重播**（靠音軌切換，不用重開檔案）
- 曲庫指向本機任何磁碟（可多個根目錄、可指向 NAS 的 UNC 路徑），適合硬碟較大的機器
- 目前**只支援本地歌曲**；雲端曲庫與線上取址尚未移植

> ⚠️ mpv 請用 **baseline** 版本（`mpv-x86_64-*.7z`，不是 `-v3`）。
> `v3` 版需要 AVX2，Intel Celeron N5105 這類 CPU 會一啟動就閃退。

安裝與設定見 [windows/README.md](./windows/README.md)。

## 📜 许可与声明

本项目**完全免费、公开源码**，仅供个人学习与技术交流。完整条款见 [LICENSE](./LICENSE)，要点：

- **禁止任何形式的营利性使用**：不得打包售卖、硬件预装、收费技术支持，或以本软件承接商业 KTV 运营。
- **二次分发须保留本协议与原作者信息**，衍生版本同样必须免费、开源、禁止商用。
- **如果您是付费买到的本软件，说明您被骗了**，请立即向平台举报并申请退款。
- 本项目基于上游「[麦动 KTV](https://gitee.com/yangyachao-X/maidong-ktv)」的界面与功能框架改造，内核与数据源部分重写；上游框架版权归原作者所有。
- 歌曲、MV 及曲库内容版权归各版权方所有，请遵守所在地区法律法规。

## 🙏 致谢

- 上游框架作者 [yangyachao-X](https://gitee.com/yangyachao-X) 提供的界面与交互基础
- [IJKPlayer](https://github.com/bilibili/ijkplayer) 提供的播放内核
- [OpenCC](https://github.com/BYVoid/OpenCC) 的繁简字对照表（Apache-2.0，已精简为 `assets/zh_tw2s.txt`）
- 所有提交 Issue、反馈机型兼容问题的使用者

<p align="center"><sub>如果这个项目帮你在客厅唱上了歌，欢迎点个 ⭐ Star</sub></p>
