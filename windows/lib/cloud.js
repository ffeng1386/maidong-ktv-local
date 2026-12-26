'use strict';
/**
 * 雲端曲庫 + 取址 + TS 解密（Windows 原生實作）
 *
 * 三個部分，全部已在 Windows 上驗證：
 *
 * 1) 曲庫（muse.db）
 *    https://mconn.cherryonline.cn/mls-api/v1/login  → RSA 加密 device_id → Set-Cookie
 *    https://mconn.cherryonline.cn/mls-api/v1/sqlite/sync → files[0].url (gz, 約 440MB)
 *    下載 → 驗 md5 → 解壓 → muse.db（約 1.04GB，71 萬首歌）
 *    查詢用 Node 內建 node:sqlite，不需要任何原生模組。
 *
 * 2) 取址
 *    GET {host}/i.php?appid&mac&sn&time&ver&vn&sign=md5(params+APP_KEY) → token
 *    GET {host}/music/do.php?appid&device&ish265&ls&musicno&resolution&sn&time&token
 *        &sign=md5(params+SDK_KEY) → data = 播放地址（單一 .ts，Content-Type: video/MP2T）
 *
 * 3) 解密（THUNDERCRYP3 等）
 *    檔案前 512 bytes 是 header：
 *      452: segmentSize/1024   453: mode(必須 0)   454: interval   457: firstEncSegment
 *      500..512: 簽名（THUNDERCRYP3 / HHCMUSECRYP1 / HHCMUSECRYP2）
 *      53 & 0x0f: key 索引 → 對應 key 表
 *    之後每 segmentSize 為一段，AES-256-ECB/NoPadding 解密，
 *    條件：segment==first 或 (segment>first && segment%interval==1)
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { loadT2S, toSimplified } = require('./library');

// 曲庫只存簡體：查詢前先把繁體關鍵字轉簡體，繁簡通吃。
const T2S = loadT2S(path.join(__dirname, 'zh_tw2s.txt'));

// ── 取址協議常數（鏡像 app/src/main/assets/mobile/ktv_api.js）─────────────
const APP_ID = 'd4eeacc6cec3434fbc8c41608a3056a0';
const APP_KEY = '024210cba40d4385a93e6c2d3249bfb5';
const SDK_KEY = '19042303a8374f67ae3fe1e25c97936f';
const VER = '4';
const VN = '4.100.5.11121504';
const HOSTS = ['http://zk.ktv1.top:6677'];
const DEFAULT_SN = '2d7bb4a7d7f8';
const DEFAULT_MAC = 'ae60e9547958';

// ── 曲庫同步常數（鏡像 MuseDbSync.kt）────────────────────────────────
const LOGIN_URL = 'https://mconn.cherryonline.cn/mls-api/v1/login';
const SYNC_URL = 'https://mconn.cherryonline.cn/mls-api/v1/sqlite/sync';
const RSA_PUBLIC_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAucL0oFErd7REM6TSNa3EZdN1YaOs4J1eCybLPyoQ9ru3q1HU67agC9FzhrCG/RvAQUya5iPmQ8Caed05vqcCVcyJChmkSOGQ7DVShe2rGuTMNlpoRV6UzfcraaVS++7m2K/+kSZJ8OAhhhVuqPruMjsFYpdtstAwvyZT28b+eENwzpp9UHqsooZc7FZ0H8kTbs6XMkw4nIWo+4HoPAhNLEY+xdHvwY6drF/3WDTvsaoMrs73TVQCEEHzZNIz2H/is9VLMnIyOfnfcJi9br78Fj2xHzxu3sAySBOTVLmUMxqYh/g1ox5OXGcW93HJkQLkBi42tFAEkWYlYyl93+jbbQIDAQAB';
const MUSIC_FILE_TYPE = 214;
const DEVICE_ID = 's00e04b021b2d';

const THUNDER_KEYS = [
  'c6d3cdd0f1ebf5ded4d7d3cebbd3dad2cecdd0b8deaccbead2c5cac3c2dba6ac', 'f5deebd8d3ced7b9dad2d3d8d0bcd9f6cbd7c9c2cab1d0f0a6f8d0afd0d3b9d4',
  'c3d4d7b2c2d5aaeecbd3b7dcbcc6b4f4b7d4b2b2fed5e0cbd3d5b2d7c6b7cef3', 'b6bdaea7ced2d2b4aac1bbd3cbc8b7d6aacbbdaecbd4cbb5f9daddc0cecbe4d7',
  'd7d3d4dde8cedaf3c7b4cbddd2d3aee7f5d6d6b2d2aed0c9cbcddbb2ddf0e6c9', 'b4d3d3b0d9d6cbe2e2aeaea2d6b8c7b2c3c9e5bbd6d9c7bcaee2d2dababac1b2',
  'd9d6cbe2e2aeaea2d6b2c7b2c3e0e5bbd6d9c7bcaee2d2dababad6b2d3d3b1bb', 'e2aeaea2d69dc7b2c35fe5bbd6d9c7bcaee2d2dababac2b2d3d3d9bbd6cbe2f0',
  '97bbecd2fab782f0c1d0f6b3bab2c8a9dec7d0ec62fdf8b1d3d2cebccef5c4dd', 'eadcd4eecad6d3bec7ae81fde6badcd7eecf98d3c1f6d1cefac8d4c2b6d2c4c6',
  'e7bed4c1b5fdd8bcbfd7d0c867d3cbcbd1d4d1d6d4d8e1c8c4c7d1d6eedee1c8', 'f2b1c8bdbbd4cfeff1b0d0f0d3cbddd4cec492d8d3c2b3e1daedb5fdb1bcf0d0',
  'd3cdd2d6d2f5d1dc81c1b3ba90eec2ee81cecece90c5fdc4ceb2d4cdc4bbd5f5', 'f5cbaee0b9c9e8cafafae5bfcdcebccef5acc3c4b9d6bccdfadcc3f5bfd6b6d2',
  'd6d3c3b7dcdad2f4b7d6b3c3fedca3f4baccd2c2eeecf3e3b7c3cabdfefcbfab', 'e0b4e4f8b8c9c9d3a3a5cfdad2cab5d2f3a6dbf3d6bfd2bfaecbcba5cec5bcc3',
];
const HHC1_KEYS = [
  'd7cad2d3d3b1e0d0d4cfcbc5bbb0b5f3d1d6d4d7a7aec3d4b6b2bad4f8bbf5b6', 'd3cfd2d0b2b6d5d2bbf8dfb2babacebec3c3b4fdb7d7d6d7b8f7aed3c9c2d3ce',
  'cec4babde1b1f5bbc9b6d3b6edf8ebf8ceb2c5b2aabbf3bbc8d6d3d0cbd2d1c5', 'f6f8dad0d4d0b6d3f2c5f8d0b5b7c7d3dcbad7e0bdb0c8c1f7aecaa6b6d6d0d4',
  'd4b1d2d7bbd8d3d3ceced7b2b4bdd3bbd1d6d4d6a7aebbd8ced1bed4e1a7fdf2', 'd3d3d3eec7b9d6d2ddb1c1b2ced4d3b1cabbdad8d3b7cacedaf2c7c5d7d7b0c6',
  'd6d7b9c3aed3dbbbc7d4c6b9f3bbe4dbd6b8d6c6aeb8bee4d3d4b8d0ebdab8d0', 'd0aabbaecbbad2d2f9cdd4e0b2b6c0b2bbf8f1bbd0babdbfd0cddac9d6b2d6d0',
  'd7b1b0b6d3a5b2f8cabec3c9b3d3f4f7ceced3d3dededadac7c7cad1f3f3c2d4', 'f8c3d3c6c0c0b9c8d6f1b1e7b8d5d4c7bbdfbbd0b6d2cac8f8b2abe7bad7d4b4',
  'd6bbd2d5aebcb2feb2b2d7d2bbbbd3d4bcd6d4b5baaabbc2d6c8cec6aacbaaa9', 'aee2c0ebd2b6d6d6d4f8aeaed0ced2d2ccded4d4c3b3b5c0f1dcc2f1c3b5c6d3',
  'cbb4b2dcb3d3bbb2c6d0d3d7dfc4e2d3cacbbeceaef9d8cab6d3c3d0f8fbcfa2', 'aee1c0cfd2d6d6ced4aeaee4c0d2d2b2f1d4d4aecbc0c0cec0f1f1cad4bcc3d0',
  'bebad0c4b4f5a2d1bad7d7d3ced3d3d0d2cfd4cad4c4bbc2b1cec9b5f0caabdc', 'bda2dee4d2bbd7cbe0d8d3f9d7d2d4d2e3b2bbd4d2b2cab9d4bbd3dbb7d3c6c6',
];
const HHC2_KEYS = [
  'b1b4d6d6f8f3aeaed5cab5b5dfc2d8c0b9cbb4b2fac0e6bbd6c9cdbfaefaf6c9', 'c0dac9c9d5c9d3d3dfcfebebc1cdd6d6eeacaeaec3d2cbc9f1e2c0fad3bfbfb6',
  'd5b5b7bddfc0b2abc7d6b4c4faf7cbaad6d3ceb2c6c3e5bbb9d2d5ced9b2dfc5', 'a8f8bfcdc1d6d7b7eedae4a3cacacacaebebebebd0c7c1c3d0bfb7f7b1cac9ce',
  'ced7d5d6aaf4dfc6d6c6d2c8aee4f2a8cacdc0d2c6e2fbb2d2cab6b1d4c6f8f8', 'f8f8f8f8c8b1b1c4a1b8dcd3d6d6d6d6aeaeaeaecac7c5b1b5bfadb0b6b6b6b6',
  'c3b5cecbedc3b4e3cbcbd5b2e3e3bdbbcab6b6caa4e0f8a4d5d2c3d5dfb2eddf', 'e1cbf2b8b8b4c7d4eff8a7f2b3bcc0c4b5d7efdac7cac0cda7aea1e2b3cdc1d6',
  'b6b9c7d4dba5fcf2b1b3beb9f8c7c3fab4d4b1d3ecf2a9c3c8c1cab2f1a6a6bb', 'd9aef8fbcebebed5b4c3c3dfb6d2b6cec3b2f8b4c7b7b9d6c9f2faaed6b1c0d3',
  'c8d2b9d7a1f2cae3d3c1bed2c3b8fcb2d3d3cab9dadab3fab9b5bfd6fad0c9ae', 'a6dad9aec7d0d0c8fce9d5a5d6d3d6c6d0daaee4d4bcb7c6add2d1dfc4b0cab9',
  'd2b6b8cebbfed1e1d6cad2b6d3aebbfeb5d6cacab1d3afaecebdb5cae1d9b1af', 'd3e4aed0b6c9cab6f8c6c7f8b3b6ced2cbf8bde6d6d1cac7aef8a4bfd7d6b5b9',
  'b9bebec2fafcfcc3b4ceb4ceceaaceaad6c9d6c9aecfaecfc8c6c8c6abc6abc6', 'f8f8dff8c7c9d2b7fcc6b2a5c8d6b9c4cbaecab1d6c9c9c6aec6cfe4b1d5b1b4',
];

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

class CloudLibrary {
  /**
   * @param {object} options
   * @param {string} options.dbPath     muse.db 路徑
   * @param {string} options.cacheDir   解碼後 .ts 暫存目錄
   * @param {string} options.sn         裝置 SN（預設沿用 app 內的值）
   * @param {string} options.mac        裝置 MAC
   */
  constructor({ dbPath, cacheDir, sn = DEFAULT_SN, mac = DEFAULT_MAC }) {
    this.dbPath = dbPath;
    this.cacheDir = cacheDir;
    this.sn = sn;
    this.mac = mac;
    this.db = null;
    this.hostOrder = HOSTS.slice();
    this.tokens = new Map();      // host → { token, at }
    this.inflight = new Map();    // musicno → Promise<path>
  }

  // ── 曲庫 ───────────────────────────────────────────────
  get available() { return fs.existsSync(this.dbPath); }

  open() {
    if (this.db) return this.db;
    this.db = new DatabaseSync(this.dbPath, { readOnly: true });
    return this.db;
  }

  close() {
    try { this.db?.close(); } catch (_) {}
    this.db = null;
  }

  version() {
    try { return fs.readFileSync(this.dbPath + '.version', 'utf8').trim(); } catch (_) { return ''; }
  }

  /** 登入 → sync → 下載 gz → 驗 md5 → 解壓 → 安裝。回傳新版本號。 */
  async sync({ onProgress = () => {} } = {}) {
    onProgress(0, 'login');
    const cookie = await this.#login();
    if (!cookie) throw new Error('library login failed');

    onProgress(2, 'check latest');
    const file = await this.#syncFile(cookie);
    if (!file) throw new Error('library sync returned no files');

    const dir = path.dirname(this.dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const gzPath = this.dbPath + '.gz.download';
    const tmpPath = this.dbPath + '.download';

    onProgress(5, `download ${file.version}`);
    await this.#download(file.url, gzPath, (pct) => onProgress(5 + Math.round(pct * 0.75), null));

    if (file.md5) {
      onProgress(82, 'verify');
      const actual = await this.#md5File(gzPath);
      if (actual.toLowerCase() !== file.md5.toLowerCase()) {
        fs.rmSync(gzPath, { force: true });
        throw new Error(`library md5 mismatch (${actual} != ${file.md5})`);
      }
    }

    onProgress(85, 'extract');
    await this.#gunzip(gzPath, tmpPath);
    fs.rmSync(gzPath, { force: true });

    onProgress(97, 'install');
    this.close();
    const backup = this.dbPath + '.backup';
    fs.rmSync(backup, { force: true });
    if (fs.existsSync(this.dbPath)) fs.renameSync(this.dbPath, backup);
    fs.renameSync(tmpPath, this.dbPath);
    fs.rmSync(backup, { force: true });
    fs.writeFileSync(this.dbPath + '.version', file.version);
    onProgress(100, 'ready');
    return file.version;
  }

  /**
   * 歌曲搜尋（中文用 LIKE、英文/拼音用索引 GLOB）。
   * 中文改走 name_trim 索引搵候選再按熱度排：直接 ORDER BY 會令 SQLite 用
   * idx_songs_rec 順序掃全表（實測 1.8~2.5s）；索引候選法約 0.25~0.4s。
   */
  searchSongs(keyword, { offset = 0, limit = 20 } = {}) {
    const query = String(keyword || '').trim();
    if (!query) return [];
    const text = toSimplified(query, T2S);
    if (!/^[\x00-\x7F]+$/.test(text)) {
      return this.open().prepare(
        `${SONG_SELECT} JOIN (SELECT rowid AS rid FROM songs INDEXED BY idx_songs_name_trim ` +
        `WHERE deleted_at IS NULL AND name_trim LIKE ?) m ON s.rowid = m.rid ` +
        `WHERE s.deleted_at IS NULL ${RECOMMEND_ORDER}, s.name ASC LIMIT ? OFFSET ?`,
      ).all(`%${text}%`, limit, offset);
    }
    const { condition, args } = this.#keywordCondition(query, 's.');
    return this.open().prepare(
      `${SONG_SELECT} WHERE s.deleted_at IS NULL AND ${condition} ${RECOMMEND_ORDER}, s.name ASC LIMIT ? OFFSET ?`,
    ).all(...args, limit, offset);
  }

  countSongs(keyword) {
    const query = String(keyword || '').trim();
    if (!query) return 0;
    const text = toSimplified(query, T2S);
    if (!/^[\x00-\x7F]+$/.test(text)) {
      return this.open().prepare(
        `SELECT COUNT(*) AS c FROM (SELECT 1 FROM songs INDEXED BY idx_songs_name_trim ` +
        `WHERE deleted_at IS NULL AND name_trim LIKE ? LIMIT 2000)`,
      ).get(`%${text}%`).c;
    }
    const { condition, args } = this.#keywordCondition(query, '');
    return this.open().prepare(
      `SELECT COUNT(*) AS c FROM (SELECT 1 FROM songs WHERE deleted_at IS NULL AND ${condition} LIMIT 2000)`,
    ).get(...args).c;
  }

  /** 歌手搜尋 → 該歌手的歌（兩段式，跟 Android 版一樣避免逐首 EXISTS）。 */
  searchBySinger(keyword, { offset = 0, limit = 20 } = {}) {
    const query = String(keyword || '').trim();
    if (!query) return [];
    const { condition, args } = this.#keywordCondition(query, '');
    const singers = this.open().prepare(
      `SELECT id FROM singers WHERE deleted_at IS NULL AND ${condition} LIMIT 64`,
    ).all(...args);
    if (!singers.length) return [];
    const placeholders = singers.map(() => '?').join(',');
    return this.open().prepare(
      `${SONG_SELECT} INNER JOIN song_singer_relations ssr ON s.id=ssr.song_id ` +
      `WHERE ssr.singer_id IN (${placeholders}) AND s.deleted_at IS NULL ` +
      `GROUP BY s.id ${RECOMMEND_ORDER} LIMIT ? OFFSET ?`,
    ).all(...singers.map((s) => s.id), limit, offset);
  }

  hot({ offset = 0, limit = 10 } = {}) {
    return this.open().prepare(
      `${SONG_SELECT} WHERE s.deleted_at IS NULL ORDER BY s.hot_score DESC LIMIT ? OFFSET ?`,
    ).all(limit, offset);
  }

  // ── 歌手分類（港台男／港台女／大陸男…）────────────────────────────────
  /** 所有分類（area × type）與歌手數，依歌手數排序。結果快取在記憶體（曲庫不會邊跑邊變）。 */
  categories() {
    if (!this.categoriesCache) {
      this.categoriesCache = this.open().prepare(
        `SELECT area, type, COUNT(*) AS n FROM singers
         WHERE deleted_at IS NULL AND name_trim <> ''
         GROUP BY area, type ORDER BY n DESC`,
      ).all();
    }
    return this.categoriesCache;
  }

  /** 某個分類下的歌手，熱門優先。 */
  /** 歌手歌曲數統計檔（由 `node cloud-cli.js counts` 產生）。 */
  countsPath() {
    return path.join(path.dirname(this.dbPath), 'singer-song-counts.json');
  }

  /**
   * 每位歌手的歌曲數。這個統計要掃 78 萬筆關聯（實測約 20 秒），
   * 所以不即時算：讀 cloud-cli 產生的統計檔；沒有檔案就回空 Map（UI 顯示「統計中」）。
   */
  songCounts() {
    try {
      const file = this.countsPath();
      const stat = fs.statSync(file);
      if (!this.songCountCache || this.countsMtime !== stat.mtimeMs) {
        this.songCountCache = new Map(JSON.parse(fs.readFileSync(file, 'utf8')));
        this.countsMtime = stat.mtimeMs;
      }
      return this.songCountCache;
    } catch (_) {
      return new Map();
    }
  }

  /** 統計檔是否就緒（未就緒時「歌曲數」排序會退回熱度）。 */
  countsReady() {
    return this.songCounts().size > 0;
  }

  /**
   * 某個分類下的歌手。
   * sort: 'hot'（熱度，預設）| 'songs'（歌曲數多→少）| 'name'（拼音姓名 A-Z）
   */
  singersInCategory({ area = '', type = '', sort = 'hot', keyword = '', offset = 0, limit = 30 } = {}) {
    const { where, args } = singerFilter(area, type, keyword);
    const counts = this.songCounts();
    const withCount = (row) => ({ ...row, song_count: counts.get(row.id) || 0 });

    if (sort === 'songs') {
      // 歌曲數要 join 1.4M 筆，改成撈整個分類後用記憶體計數排序（分頁再切）
      this.songsOrderCache = this.songsOrderCache || new Map();
      const cacheKey = `${area}|${type}|${String(keyword || '')}`;
      const cachedRows = this.songsOrderCache.get(cacheKey);
      if (cachedRows) return cachedRows.slice(offset, offset + limit).map(withCount);
      const rows = this.open().prepare(
        `SELECT id, name, type, area, hot_score, name_cap FROM singers
         WHERE deleted_at IS NULL AND name_trim <> '' ${where}`,
      ).all(...args);
      rows.sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0)
        || b.hot_score - a.hot_score
        || String(a.name_cap || a.name).localeCompare(String(b.name_cap || b.name)));
      this.songsOrderCache.set(cacheKey, rows);   // 分類內順序不快變，快取起來
      return rows.slice(offset, offset + limit).map(withCount);
    }

    const order = sort === 'name' ? 'name_cap ASC, name ASC' : 'hot_score DESC, name ASC';
    return this.open().prepare(
      `SELECT id, name, type, area, hot_score, name_cap FROM singers
       WHERE deleted_at IS NULL AND name_trim <> '' ${where}
       ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).all(...args, limit, offset).map(withCount);
  }

  countSingersInCategory({ area = '', type = '', keyword = '' } = {}) {
    const { where, args } = singerFilter(area, type, keyword);
    return this.open().prepare(
      `SELECT COUNT(*) AS c FROM singers
       WHERE deleted_at IS NULL AND name_trim <> '' ${where}`,
    ).get(...args).c;
  }

  /** 某位歌手的歌（雲端曲庫）。 */
  songsBySinger(singerId, { offset = 0, limit = 30 } = {}) {
    return this.open().prepare(
      `${SONG_SELECT} INNER JOIN song_singer_relations ssr ON s.id=ssr.song_id ` +
      `WHERE ssr.singer_id=? AND s.deleted_at IS NULL ${RECOMMEND_ORDER} LIMIT ? OFFSET ?`,
    ).all(singerId, limit, offset);
  }

  countSongsBySinger(singerId) {
    return this.open().prepare(
      'SELECT COUNT(*) AS c FROM song_singer_relations WHERE singer_id=? AND deleted_at IS NULL',
    ).get(singerId).c;
  }

  getSongById(id) {
    return this.open().prepare(`${SONG_SELECT} WHERE s.id=? AND s.deleted_at IS NULL`).get(id) || null;
  }

  #keywordCondition(query, alias) {
    const text = toSimplified(query, T2S);
    const latin = /^[\x00-\x7F]+$/.test(text);
    const args = [];
    if (latin) {
      const pattern = text.toUpperCase().replace(/\[/g, '[[]') + '*';
      return { condition: `(${alias}name_cap GLOB ? OR ${alias}name_full GLOB ?)`, args: [pattern, pattern] };
    }
    const like = `%${text}%`;
    return { condition: `(${alias}name_trim LIKE ? OR ${alias}name LIKE ?)`, args: [like, like] };
  }

  // ── 取址 ───────────────────────────────────────────────
  /** musicno = songs.filename 去掉 .ts/.ls */
  static musicNo(song) {
    return String(song?.filename || '').replace(/\.(ts|ls)$/i, '');
  }

  async #token(host) {
    const cached = this.tokens.get(host);
    if (cached && Date.now() - cached.at < 4 * 60 * 1000) return cached.token;
    const time = Math.floor(Date.now() / 1000);
    const params = `appid=${APP_ID}&mac=${this.mac}_${this.sn}&sn=${this.sn}&time=${time}&ver=${VER}&vn=${VN}`;
    const res = await fetch(`${host}/i.php?${params}&sign=${md5(params + APP_KEY)}`, {
      signal: AbortSignal.timeout(8000), headers: { Accept: '*/*' },
    });
    const json = await res.json();
    if (json.code !== 200 || !json.token) throw new Error(`i.php code=${json.code} ${json.msg || ''}`);
    this.tokens.set(host, { token: json.token, at: Date.now() });
    return json.token;
  }

  /**
   * 換一組隨機 device（mac / sn）。
   * 上游 ktv_api.js 在取址失敗時會這樣重試最多 3 輪 —— 固定 device 被服務端
   * 用掉（回 code=400）時，換 device 就能過。
   */
  regenerateDevice() {
    this.mac = randomHex(16);
    this.sn = randomHex(16);
    this.tokens.clear();
    return { mac: this.mac, sn: this.sn };
  }

  /** 回傳可直接播放的 URL（單一 .ts）。 */
  async resolveUrl(musicno, { resolution = '720', h265 = false, deviceRetries = 3 } = {}) {
    if (!musicno) throw new Error('missing musicno');
    let lastFailures = [];
    for (let round = 0; round <= deviceRetries; round++) {
      if (round > 0) this.regenerateDevice();     // 跟上游一樣：失敗就換 device 再試
      const failures = [];
      for (const host of this.hostOrder.slice()) {
        try {
          const token = await this.#token(host);
          const time = Math.floor(Date.now() / 1000);
          const params = `appid=${APP_ID}&device=${this.mac}_${this.sn}&ish265=${h265 ? 1 : 0}&ls=1` +
            `&musicno=${musicno}&resolution=${resolution}&sn=${this.sn}&time=${time}&token=${token}`;
          const res = await fetch(`${host}/music/do.php?${params}&sign=${md5(params + SDK_KEY)}`, {
            signal: AbortSignal.timeout(8000), headers: { Accept: '*/*' },
          });
          const json = await res.json();
          if (json.code === 200 && json.data) {
            // 成功的源排到最前
            this.hostOrder = [host, ...this.hostOrder.filter((h) => h !== host)];
            return json.data;
          }
          // 記下每個來源各自的失敗原因，最後一起回報（只留最後一個很難查）
          const label = (() => { try { return new URL(host).host; } catch (_) { return host; } })();
          failures.push(`device ${this.mac.slice(0, 6)}… ${label} code=${json.code}${json.msg ? ` ${json.msg}` : ''}`);
        } catch (error) {
          const label = (() => { try { return new URL(host).host; } catch (_) { return host; } })();
          failures.push(`device ${this.mac.slice(0, 6)}… ${label} ${error.message}`);
        }
        // 失敗的源沉底
        this.hostOrder = [...this.hostOrder.filter((h) => h !== host), host];
      }
      lastFailures = failures;
    }
    throw new Error(`all sources failed (${deviceRetries + 1} device attempts): ${lastFailures.join(' | ')}`);
  }

  // ── 下載 + 解密 ────────────────────────────────────────
  /**
   * 確保本地有一份可播放的檔案；已存在就直接回傳。
   * @returns {Promise<{path: string, cached: boolean}>}
   */
  async ensurePlayable(song, { onProgress = () => {} } = {}) {
    const musicno = CloudLibrary.musicNo(song);
    if (!musicno) throw new Error('song has no musicno');
    const target = path.join(this.cacheDir, `${musicno}.ts`);
    const meta = `${target}.json`;
    if (fs.existsSync(target) && fs.existsSync(meta)) return { path: target, cached: true };
    if (this.inflight.has(musicno)) return this.inflight.get(musicno);

    const task = (async () => {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const url = await this.resolveUrl(musicno);
      const raw = `${target}.download`;
      onProgress(0, 'download');
      await this.#download(url, raw, (pct) => onProgress(Math.round(pct * 0.9), null));
      if (decryptNeeded(raw)) {
        onProgress(93, 'decrypt');
        const out = `${target}.plain`;
        decryptFile(raw, out);
        fs.rmSync(raw, { force: true });
        fs.renameSync(out, target);
      } else {
        fs.renameSync(raw, target);
      }
      onProgress(100, 'done');
      fs.writeFileSync(meta, JSON.stringify({ musicno, at: Date.now(), size: fs.statSync(target).size }));
      return { path: target, cached: false };
    })().finally(() => this.inflight.delete(musicno));

    this.inflight.set(musicno, task);
    return task;
  }

  // ── 同步用的私有方法 ───────────────────────────────────
  async #login() {
    const key = crypto.createPublicKey({ key: Buffer.from(RSA_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    const encrypted = crypto.publicEncrypt(
      { key, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({ device_id: DEVICE_ID })),
    ).toString('base64');
    const res = await fetch(LOGIN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: '*/*', 'User-Agent': 'MaidongKTV/1.2' },
      body: JSON.stringify({
        encrypted_data: encrypted, ip: '172.16.32.15', dns: '', router: '',
        subnet_mask: '255.255.255.0', channel: 'common', mode: 'ott',
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
    const cookie = (cookies || []).map((c) => (c || '').split(';')[0]).find((c) => c.startsWith('muse-portal-connector='));
    await res.arrayBuffer().catch(() => {});
    return cookie || null;
  }

  async #syncFile(cookie) {
    const res = await fetch(SYNC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: '*/*', Cookie: cookie, 'User-Agent': 'MaidongKTV/1.2' },
      body: JSON.stringify({ last_sync_at: 0, music_file_type: MUSIC_FILE_TYPE }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const file = (json.files || [])[0];
    if (!file || !file.url) return null;
    const version = String(file.date || file.day || file.db_vc || '0');
    return { url: file.url, md5: file.md5 || '', version };
  }

  async #download(url, dest, onProgress) {
    const host = (() => { try { return new URL(url).host; } catch (_) { return '?'; } })();
    let res;
    try {
      res = await fetch(url, { headers: { 'User-Agent': 'MaidongKTV/1.2', Accept: '*/*' } });
    } catch (error) {
      const cause = error.cause || {};
      throw new Error(`download failed: ${error.message}${cause.code ? ` (${cause.code})` : ''} host=${host}`);
    }
    if (!res.ok) throw new Error(`download failed HTTP ${res.status} host=${host}`);
    const total = Number(res.headers.get('content-length') || 0);
    let read = 0, lastPct = -1;
    const fd = fs.openSync(dest, 'w');
    try {
      for await (const chunk of res.body) {
        fs.writeSync(fd, chunk);
        read += chunk.length;
        if (total > 0) {
          const pct = Math.min(99, Math.floor((read * 100) / total));
          if (pct !== lastPct) { lastPct = pct; onProgress(pct); }
        }
      }
    } catch (error) {
      const cause = error.cause || {};
      throw new Error(`download interrupted after ${read} bytes: ${error.message}${cause.code ? ` (${cause.code})` : ''} host=${host}`);
    } finally { fs.closeSync(fd); }
  }

  #md5File(file) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('md5');
      const stream = fs.createReadStream(file, { highWaterMark: 8 << 20 });
      stream.on('data', (d) => hash.update(d));
      stream.on('error', reject);
      stream.on('end', () => resolve(hash.digest('hex').toUpperCase()));
    });
  }

  #gunzip(src, dest) {
    return new Promise((resolve, reject) => {
      const input = fs.createReadStream(src, { highWaterMark: 8 << 20 });
      const output = fs.createWriteStream(dest);
      const gunzip = zlib.createGunzip();
      input.on('error', reject);
      gunzip.on('error', reject);
      output.on('error', reject);
      output.on('finish', resolve);
      input.pipe(gunzip).pipe(output);
    });
  }
}

// ── 模組層工具 ────────────────────────────────────────────
/** 隨機 hex 字串（上游換 device 重試時用，mac/sn 各 16 碼）。 */
function randomHex(n) {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < n; i++) out += chars[(Math.random() * 16) | 0];
  return out;
}

/** 分類過濾條件：area / type 可各自留空（空 = 不限）。 */
function categoryFilter(area, type) {
  const clauses = [];
  const args = [];
  if (area) { clauses.push('area=?'); args.push(area); }
  if (type) { clauses.push('type=?'); args.push(type); }
  return { where: clauses.length ? `AND ${clauses.join(' AND ')}` : '', args };
}

/**
 * 歌手過濾：area / type / keyword。
 * keyword 為 ASCII 時走拼音索引（name_cap/name_full GLOB），中文走 LIKE。
 */
function singerFilter(area, type, keyword) {
  const { where, args } = categoryFilter(area, type);
  const kw = toSimplified(String(keyword || '').trim(), T2S);
  if (!kw) return { where, args };
  if (/^[\x00-\x7F]+$/.test(kw)) {
    const pattern = kw.toUpperCase().replace(/\[/g, '[[]') + '*';
    return { where: `${where} AND (name_cap GLOB ? OR name_full GLOB ?)`, args: [...args, pattern, pattern] };
  }
  const like = `%${kw}%`;
  return { where: `${where} AND (name_trim LIKE ? OR name LIKE ?)`, args: [...args, like, like] };
}

const SONG_SELECT =
  'SELECT s.id, s.tid, s.name, s.name_cap, s.name_full, s.lang, s.filename, s.hot_score, ' +
  's.rec_score, s.original, s.accomp, s.lyrics, s.o_mode_channels_str, ' +
  "(SELECT group_concat(sg.name,'、') FROM song_singer_relations ssr " +
  'INNER JOIN singers sg ON sg.id=ssr.singer_id WHERE ssr.song_id=s.id) AS singer_names ' +
  'FROM songs s ';
const RECOMMEND_ORDER = 'ORDER BY s.rec_score DESC, s.local_hot_score DESC, s.hot_score DESC';

const SIGNATURES = ['THUNDERCRYP3', 'HHCMUSECRYP1', 'HHCMUSECRYP2'];

function decryptNeeded(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(512);
    fs.readSync(fd, head, 0, 512, 0);
    if (head[0] !== 0x47) return true;
    return SIGNATURES.includes(head.subarray(500, 512).toString('ascii'));
  } finally { fs.closeSync(fd); }
}

/** 解密 THUNDER/HHC 加密的 TS（就地輸出到 outPath）。 */
function decryptFile(inputFile, outPath) {
  const fd = fs.openSync(inputFile, 'r');
  const header = Buffer.alloc(512);
  fs.readSync(fd, header, 0, 512, 0);
  const signature = header.subarray(500, 512).toString('ascii');
  const table = signature === 'THUNDERCRYP3' ? THUNDER_KEYS
    : signature === 'HHCMUSECRYP1' ? HHC1_KEYS
      : signature === 'HHCMUSECRYP2' ? HHC2_KEYS : null;
  if (!table) { fs.closeSync(fd); throw new Error(`unknown encryption signature: ${signature}`); }

  const key = Buffer.from(table[header[53] & 0x0f], 'hex');
  const segmentSize = header[452] * 1024;
  const mode = header[453];
  const interval = header[454];
  const firstEncrypted = header[457];
  if (!segmentSize) { fs.closeSync(fd); throw new Error('invalid segment size'); }
  if (mode !== 0) { fs.closeSync(fd); throw new Error(`unsupported encryption mode ${mode}`); }

  const total = fs.statSync(inputFile).size - 512;
  const out = fs.openSync(outPath, 'w');
  const buffer = Buffer.alloc(segmentSize);
  let offset = 0, segmentIndex = 0;
  try {
    while (offset < total) {
      const want = Math.min(segmentSize, total - offset);
      const n = fs.readSync(fd, buffer, 0, want, 512 + offset);
      if (n <= 0) break;
      const chunk = buffer.subarray(0, n);
      const encrypt = interval === 0
        || segmentIndex === firstEncrypted
        || (segmentIndex > firstEncrypted && segmentIndex % interval === 1);
      let data = chunk;
      if (encrypt) {
        const encLen = n - (n % 16);
        if (encLen > 0) {
          const decipher = crypto.createDecipheriv('aes-256-ecb', key, null);
          decipher.setAutoPadding(false);
          const plain = Buffer.concat([decipher.update(chunk.subarray(0, encLen)), decipher.final()]);
          data = encLen < n ? Buffer.concat([plain, chunk.subarray(encLen)]) : plain;
        }
      }
      fs.writeSync(out, data);
      offset += n; segmentIndex += 1;
    }
  } finally {
    fs.closeSync(out);
    fs.closeSync(fd);
  }
  return outPath;
}

module.exports = { CloudLibrary, decryptFile, decryptNeeded };

