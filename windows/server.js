'use strict';
/**
 * Maidong KTV — Windows 播放端。
 *
 * 只做「後端 + 播放器」：HTTP 介面與 Android 版 LocalRemoteServer 相同，
 * 所以原本的手機點歌頁（/）完全不用改，重新整理就能控制這台電腦。
 *
 * 播放交給瀏覽器頁面 /tv（HTML5 <video>），不需要 mpv / VLC 之類的外部程式。
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { Library, loadT2S, isInside } = require('./lib/library');
const { VlcPlayer } = require('./lib/player-vlc');
const { MpvPlayer } = require('./lib/player-mpv');

const ROOT = __dirname;
const CONFIG_FILE = path.join(ROOT, 'config.json');
const EXAMPLE_FILE = path.join(ROOT, 'config.example.json');

/** 讀設定；第一次啟動時自動由 config.example.json 產生一份。 */
function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    if (fs.existsSync(EXAMPLE_FILE)) fs.copyFileSync(EXAMPLE_FILE, CONFIG_FILE);
    else fs.writeFileSync(CONFIG_FILE, JSON.stringify({ port: 8765, libraryRoots: [] }, null, 2));
    console.log('[config] 已建立 config.json，請編輯 libraryRoots 指向放歌的磁碟。');
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  // 相對路徑一律以程式所在目錄為基準（雙擊 start.bat 時的工作目錄不一定是這裡）
  const abs = (p) => (path.isAbsolute(p) ? p : path.resolve(ROOT, p));
  cfg.libraryRoots = (cfg.libraryRoots || []).map(abs);
  cfg.extraRoots = (cfg.extraRoots || []).map(abs);
  if (cfg.libraryRoots.length === 0) {
    const fallback = path.join(ROOT, 'songs');
    fs.mkdirSync(fallback, { recursive: true });
    cfg.libraryRoots = [fallback];
    console.log(`[config] libraryRoots 為空，改用 ${fallback}（把歌複製進去即可）`);
  }
  return cfg;
}

const CONFIG = loadConfig();
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(ROOT, CONFIG.dataDir || 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav',
};

// ── 曲庫 ────────────────────────────────────────────────────────────────
const t2s = loadT2S(path.join(ROOT, 'lib', 'zh_tw2s.txt'));
const library = new Library(CONFIG.libraryRoots.concat(CONFIG.extraRoots || []), t2s);
const scanned = library.scan();
console.log(`[library] ${scanned} 首，根目錄: ${library.roots.join(' | ')}`);
if (scanned === 0) console.log('[library] 沒掃到歌：請確認 config.json 的 libraryRoots 指向真的有 .mp4/.mkv/.mp3 的資料夾');

// ── 播放引擎：mpv（首選）→ VLC（備援）→ 瀏覽器 ─────────────────────────
const PLAYER_MODE = String(CONFIG.player || 'auto').toLowerCase();   // auto | mpv | vlc | browser
const MPV_EXE = (() => {
  const candidates = [];
  if (CONFIG.mpvPath) candidates.push(path.resolve(ROOT, CONFIG.mpvPath));
  candidates.push(
    path.join(ROOT, 'mpv', 'mpv.exe'),
    'C:\\Program Files\\mpv\\mpv.exe',
    'C:\\Program Files (x86)\\mpv\\mpv.exe',
  );
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
})();
const VLC_EXE = (() => {
  const candidates = [];
  if (CONFIG.vlcPath) candidates.push(path.resolve(ROOT, CONFIG.vlcPath));
  candidates.push(
    path.join(ROOT, 'vlc', 'vlc.exe'),
    'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
    'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe',
  );
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
})();

const onTrackEnd = () => { advanceQueue().catch((e) => console.error('[player] 接歌失敗', e.message)); };

const mpv = new MpvPlayer({ exe: MPV_EXE, onEnd: onTrackEnd });
const vlc = new VlcPlayer({
  exe: VLC_EXE,
  port: CONFIG.vlcPort || 8099,
  password: CONFIG.vlcPassword || 'maidong',
  onEnd: onTrackEnd,
});

/** 兩種播放器統一介面：{kind, play, pause, resume, seek, setVolume, setAudioTrack, status, stop, shutdown} */
const engines = {
  mpv: {
    kind: 'mpv',
    play: (file, options) => mpv.play(file, options),
    pause: () => mpv.pause(),
    resume: () => mpv.resume(),
    seek: (s) => mpv.seek(s),
    setVolume: (v) => mpv.setVolume(v),
    setAudioTrack: (id) => mpv.setAudioTrack(id),
    status: () => mpv.status(),
    stop: () => mpv.stop(),
    shutdown: () => mpv.shutdown(),
  },
  vlc: {
    kind: 'vlc',
    play: (file, options) => vlc.play(file, options),
    pause: () => vlc.pause(),
    resume: () => vlc.resume(),
    seek: (s) => vlc.seek(s),
    setVolume: (v) => vlc.setVolume(v),
    setAudioTrack: (id) => vlc.setAudioTrack(id),
    status: async () => {
      const st = await vlc.status();
      if (!st) return null;
      return {
        state: st.state,
        time: typeof st.time === 'number' ? st.time : 0,
        length: typeof st.length === 'number' ? st.length : 0,
        audioTracks: VlcPlayer.audioTracks(st),
      };
    },
    stop: () => vlc.stop(),
    shutdown: () => vlc.shutdown(),
  },
};

let engine = null;          // null = 瀏覽器模式
let engineKind = 'browser';

async function initEngine() {
  if (PLAYER_MODE === 'browser') { engineKind = 'browser'; return; }
  if (PLAYER_MODE === 'mpv' || PLAYER_MODE === 'auto') {
    if (mpv.available) {
      try { await mpv.start(); engine = engines.mpv; engineKind = 'mpv'; console.log(`[player] 模式: mpv (${MPV_EXE})`); return; }
      catch (error) { console.log(`[player] mpv 不可用：${error.message}`); }
    } else {
      console.log(`[player] 找不到 mpv: ${MPV_EXE}`);
    }
    if (PLAYER_MODE === 'mpv') { engineKind = 'browser'; console.log('[player] 指定 mpv 但啟動失敗，退回瀏覽器'); return; }
  }
  if (vlc.available) { engine = engines.vlc; engineKind = 'vlc'; console.log(`[player] 模式: VLC (${VLC_EXE})`); return; }
  engineKind = 'browser';
  console.log(`[player] 模式: 瀏覽器（找不到 mpv / ${VLC_EXE}）`);
}

// ── 播放狀態（持久化到 data/state.json）──────────────────────────────────
const DEFAULT_EQ = {
  enabled: false,
  preset: '标准',
  globalMix: false,
  minDb: -12,
  maxDb: 12,
  presets: ['标准', '流行', '摇滚', '人声', '关闭'],
  bands: [
    { label: '60', level: 0 }, { label: '230', level: 0 }, { label: '910', level: 0 },
    { label: '3600', level: 0 }, { label: '14000', level: 0 },
  ],
};

const state = {
  queue: [],          // queue[0] 為正在播放
  playing: false,
  position: 0,
  musicVolume: 85,
  micVolume: 70,
  vocalMode: 'accompany',
  equalizer: JSON.parse(JSON.stringify(DEFAULT_EQ)),
};

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    Object.assign(state, saved);
    state.playing = false;            // 重開機後不自動播放
    state.equalizer = { ...DEFAULT_EQ, ...(saved.equalizer || {}) };
    // 佇列裡的歌可能已被刪除，過濾掉不存在的
    state.queue = (state.queue || []).filter((s) => s && library.get(s.id));
  } catch (_) { /* 第一次啟動 */ }
}

function saveState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (error) { console.error('[state] 儲存失敗', error.message); }
}

function publicSong(song) {
  if (!song) return null;
  const { id, title, singer, language, category, remote } = song;
  return { id, title, singer, language: language || '', category: category || '本地', remote: !!remote };
}

function currentSong() { return state.queue[0] || null; }

// ── 播放控制（原生模式由 VLC 執行，瀏覽器模式交給 /tv 頁面）──────────────
async function startCurrent() {
  const song = currentSong();
  state.position = 0;
  if (!song) { state.playing = false; return; }
  if (!engine) { state.playing = true; return; }
  const full = library.get(song.id);
  if (!full) { state.playing = false; return; }
  const accompaniment = state.vocalMode === 'accompany' ? full.accompanimentPath : null;
  try {
    await engine.play(full.path, { accompaniment, volume: state.musicVolume });
    state.playing = true;
  } catch (error) {
    console.error('[player] 播放失敗', error.message);
    state.playing = false;
  }
}

async function advanceQueue() {
  state.queue.shift();
  state.position = 0;
  if (state.queue.length) await startCurrent();
  else state.playing = false;
  saveState();
}

/** 原生模式：每秒同步 VLC 狀態（時間／播放中）。播完由 VLC 程序結束事件處理。 */
async function syncPlayer() {
  if (!engine || !state.queue.length) return;
  const st = await engine.status();
  if (!st) return;
  state.position = typeof st.time === 'number' ? st.time : 0;
  state.duration = typeof st.length === 'number' ? st.length : 0;
  if (st.state === 'playing') state.playing = true;
  else if (st.state === 'paused') state.playing = false;
}
setInterval(() => { syncPlayer().catch(() => {}); }, 1000);

/** 依 vocalMode 決定：有外部伴奏 MP3 就重播並疊上去，否則切 VLC 音軌。 */
async function applyAudioMode(song) {
  if (!engine || !song) return;
  const full = library.get(song.id);
  if (!full) return;
  if (state.vocalMode === 'accompany' && full.accompanimentPath) {
    await startCurrent();                       // 重新開檔，輸入外部伴奏
    return;
  }
  const status = await engine.status();
  const tracks = status?.audioTracks || [];
  if (tracks.length < 2) return;                // 單音軌檔案沒得切
  const originalId = CONFIG.audioTrackOriginal || tracks[0].id;
  const accompanyId = CONFIG.audioTrackAccompany || tracks[1].id;
  await engine.setAudioTrack(state.vocalMode === 'original' ? originalId : accompanyId);
}

// ── HTTP ────────────────────────────────────────────────────────────────
function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); }
    });
  });
}

function serveStatic(res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/** 影片串流，支援 Range（拖動進度條要用）。 */
function serveMedia(req, res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { json(res, { ok: false, error: '檔案不存在' }, 404); return; }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const q = url.searchParams;

  if (pathname === '/api/v1/state' && req.method === 'GET') {
    const cur = currentSong();
    return json(res, {
      ok: true,
      playing: state.playing,
      position: state.position,
      current: publicSong(cur),
      next: publicSong(state.queue[1]),
      queueSize: Math.max(state.queue.length - 1, 0),
      musicVolume: state.musicVolume,
      micVolume: state.micVolume,
      vocalMode: state.vocalMode,
      equalizer: state.equalizer,
      mode: engineKind,
      restartToken: state.restartToken || 0,
      server: 'windows',
    });
  }

  if (pathname === '/api/v1/songs' && req.method === 'GET') {
    const keyword = q.get('q') || '';
    const page = Math.max(parseInt(q.get('page') || '1', 10), 1);
    const pageSize = Math.min(Math.max(parseInt(q.get('pageSize') || '20', 10), 1), 100);
    const result = library.search(keyword, (page - 1) * pageSize, pageSize);
    return json(res, {
      ok: true,
      scope: q.get('scope') || 'local',
      songs: result.songs.map(publicSong),
      hasMore: result.hasMore,
      localCount: library.songs.length,
      total: result.total,
      page,
    });
  }

  if (pathname === '/api/v1/hot' && req.method === 'GET') {
    const page = Math.max(parseInt(q.get('page') || '1', 10), 1);
    const pageSize = Math.min(Math.max(parseInt(q.get('pageSize') || '10', 10), 1), 50);
    const offset = (page - 1) * pageSize;
    const slice = library.songs.slice(offset, offset + pageSize);
    return json(res, {
      ok: true, page,
      songs: slice.map(publicSong),
      hasPrevious: page > 1,
      hasMore: offset + pageSize < library.songs.length,
    });
  }

  if (pathname === '/api/v1/queue') {
    if (req.method === 'GET') return json(res, { ok: true, queue: state.queue.map(publicSong) });
    if (req.method === 'POST') {
      const body = await readBody(req);
      const song = library.get(body.songId);
      if (!song) return json(res, { ok: false, error: '找不到這首歌' }, 404);
      if (!state.queue.some((s) => s.id === song.id)) state.queue.push(publicSong(song));
      if (state.queue.length === 1) { await startCurrent(); }
      saveState();
      return json(res, { ok: true, queueSize: Math.max(state.queue.length - 1, 0) });
    }
  }

  const queueMatch = /^\/api\/v1\/queue\/(.+)$/.exec(pathname);
  if (queueMatch) {
    const id = decodeURIComponent(queueMatch[1]);
    const index = state.queue.findIndex((s) => s.id === id);
    if (index < 0) return json(res, { ok: false, error: '歌單裡沒有這首歌' }, 404);
    if (req.method === 'DELETE') {
      state.queue.splice(index, 1);
      if (index === 0) { state.position = 0; await startCurrent(); if (!state.queue.length && engine) await engine.stop().catch(() => {}); }
      saveState();
      return json(res, { ok: true });
    }
    if (req.method === 'PATCH') {          // 置頂：插到下一首
      const [song] = state.queue.splice(index, 1);
      state.queue.splice(Math.min(1, state.queue.length), 0, song);
      saveState();
      return json(res, { ok: true });
    }
  }

  if (pathname === '/api/v1/player/actions' && req.method === 'POST') {
    const { action } = await readBody(req);
    if (engine) {
      if (action === 'replay') {
        state.restartToken = (state.restartToken || 0) + 1;
        state.position = 0; state.playing = true;
        await engine.seek(0).catch(() => {});
        await engine.resume().catch(() => {});
        saveState();
        return json(res, { ok: true, playing: true });
      }
      if (action === 'pause') { await engine.pause(); state.playing = false; }
      else if (action === 'resume' || action === 'play') { await engine.resume(); state.playing = true; }
      else if (action === 'next') { await advanceQueue(); return json(res, { ok: true, playing: state.playing }); }
      else if (action === 'prev') { await engine.seek(0); state.position = 0; }
      else if (action === 'stop') { await engine.stop(); state.playing = false; state.position = 0; }
      saveState();
      return json(res, { ok: true, playing: state.playing });
    }
    if (action === 'replay') {
      state.restartToken = (state.restartToken || 0) + 1;
      state.position = 0; state.playing = true;
    }
    else if (action === 'pause') state.playing = false;
    else if (action === 'resume' || action === 'play') state.playing = true;
    else if (action === 'next') {
      state.queue.shift();
      state.position = 0;
      state.playing = state.queue.length > 0;
    } else if (action === 'prev') { state.position = 0; }
    else if (action === 'stop') { state.playing = false; state.position = 0; }
    saveState();
    return json(res, { ok: true, playing: state.playing });
  }

  if (pathname === '/api/v1/player/audio' && req.method === 'PATCH') {
    const body = await readBody(req);
    const beforeMode = state.vocalMode;
    if (typeof body.musicVolume === 'number') {
      state.musicVolume = Math.max(0, Math.min(100, body.musicVolume));
      if (engine) await engine.setVolume(state.musicVolume).catch(() => {});
    }
    if (body.vocalMode === 'original' || body.vocalMode === 'accompany') state.vocalMode = body.vocalMode;
    saveState();
    if (engine && state.vocalMode !== beforeMode) await applyAudioMode(currentSong());
    return json(res, { ok: true, musicVolume: state.musicVolume, vocalMode: state.vocalMode });
  }

  if (pathname === '/api/v1/player/equalizer' && req.method === 'PATCH') {
    const body = await readBody(req);
    const eq = state.equalizer;
    if (typeof body.enabled === 'boolean') eq.enabled = body.enabled;
    if (typeof body.preset === 'string') {
      eq.preset = body.preset === '关闭' ? '标准' : body.preset;
      if (body.preset === '关闭') eq.enabled = false;
      if (body.preset === '标准') eq.bands.forEach((b) => { b.level = 0; });
    }
    if (Array.isArray(body.levels)) {
      for (let i = 0; i < eq.bands.length; i++) {
        if (typeof body.levels[i] === 'number') eq.bands[i].level = body.levels[i];
      }
      eq.enabled = true;
      eq.preset = '自定义';
    }
    saveState();
    return json(res, { ok: true, equalizer: eq });
  }

  // 重新掃描曲庫（新增/刪除檔案後不必重啟）
  if (pathname === '/api/v1/library/rescan' && req.method === 'POST') {
    const count = library.scan();
    return json(res, { ok: true, count, roots: library.roots });
  }

  // 播放端（/tv 頁面）回報事件
  if (pathname === '/api/v1/player/events' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.type === 'ended') {
      state.queue.shift();
      state.position = 0;
      state.playing = state.queue.length > 0;
      saveState();
      return json(res, { ok: true, current: publicSong(currentSong()) });
    }
    if (body.type === 'time' && typeof body.position === 'number') {
      state.position = body.position;
      return json(res, { ok: true });
    }
    return json(res, { ok: true });
  }

  return json(res, { ok: false, error: 'Not found' }, 404);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);

    if (url.pathname === '/' || url.pathname === '/index.html') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'mobile', 'index.html'));
    }
    if (url.pathname === '/tv') return serveStatic(res, path.join(PUBLIC_DIR, 'tv.html'));

    if (url.pathname.startsWith('/media/')) {
      const id = decodeURIComponent(url.pathname.slice('/media/'.length));
      const song = library.get(id);
      if (!song) return json(res, { ok: false, error: '找不到檔案' }, 404);
      return serveMedia(req, res, song.path);
    }

    const safe = path.normalize(url.pathname).replace(/^([/\\])+/, '');
    const file = path.join(PUBLIC_DIR, safe);
    if (isInside(PUBLIC_DIR, file)) return serveStatic(res, file);
    res.writeHead(403); res.end('Forbidden');
  } catch (error) {
    console.error('[error]', error);
    json(res, { ok: false, error: error.message }, 500);
  }
});

(async () => {
  loadState();
  await initEngine();
  if (process.argv.includes('--selftest')) {
    console.log(`[selftest] 播放引擎 = ${engineKind}`);
    console.log(`[selftest] mpv = ${mpv.available ? MPV_EXE : '未找到'}`);
    console.log(`[selftest] vlc = ${vlc.available ? VLC_EXE : '未找到'}`);
    console.log(`[selftest] 曲庫 = ${library.songs.length} 首 (${library.roots.join(' | ')})`);
    if (engine) await engine.shutdown().catch(() => {});
    process.exit(0);
  }
  const os = require('node:os');
  server.listen(CONFIG.port, () => {
    const lan = Object.values(os.networkInterfaces()).flat()
      .filter((n) => n && n.family === 'IPv4' && !n.internal)
      .map((n) => n.address);
    console.log(`[server] 手機點歌頁 http://${lan[0] || 'localhost'}:${CONFIG.port}/`);
    console.log(`[server] 播放頁（狀態看板） http://localhost:${CONFIG.port}/tv`);
    console.log(`[server] 區網地址: ${lan.join(', ') || '(無)'}`);
  });
})();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (engine) await engine.shutdown().catch(() => {});
    process.exit(0);
  });
}
