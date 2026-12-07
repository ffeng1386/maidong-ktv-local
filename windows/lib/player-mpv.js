'use strict';
/**
 * 原生播放：mpv（JSON IPC over Windows named pipe）。
 *
 * 選 mpv 的原因：音軌切換（aid）、外部 MP3 伴奏（per-file 選項 audio-file）、
 * 幾乎所有容器/編碼都能吃，而且 IPC 是純文字 JSON，比 VLC 的 HTTP 介面精準。
 *
 * 需求：mpv.exe 需放在 windows\mpv\mpv.exe，或設定 config.json 的 mpvPath。
 * 注意：老 CPU（如 Athlon 64 X2）跑不動新版 shinchiro build，會卡在啟動；
 *       這種情況請改用 VLC 模式（player: "vlc"）。
 */
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

class MpvPlayer {
  /**
   * @param {object} options
   * @param {string} options.exe        mpv.exe 路徑
   * @param {string} [options.pipeName] IPC 具名管道名稱
   * @param {Function} [options.onEnd]  播完回呼
   * @param {boolean} [options.fullscreen] 視窗全螢幕（電視使用時開）
   * @param {boolean} [options.borderless] 無邊框
   * @param {boolean} [options.osc]      顯示 mpv 內建控制列（預設關，控制交給手機頁）
   */
  constructor({ exe, pipeName = 'maidong-mpv', onEnd = null, fullscreen = true, borderless = true, osc = false, windowRect = null, onTop = true }) {
    this.exe = exe;
    this.pipe = `\\\\.\\pipe\\${pipeName}`;
    this.onEnd = onEnd;
    this.fullscreen = fullscreen;
    this.borderless = borderless;
    this.osc = osc;
    this.onTop = onTop;   // mini 模式不要置頂，免得蓋住別的視窗
    // 有給範圍就「無邊框鋪滿指定矩形」，而不是用 --fullscreen。
    // 全螢幕獨佔會讓其他視窗（控制列）畫不上去。
    this.windowRect = windowRect;
    this.proc = null;
    this.lastExit = null;
    this.sock = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.eof = false;
    this.started = false;
  }

  get available() { return !!(this.exe && fs.existsSync(this.exe)); }
  get running() { return !!this.proc; }

  /** 啟動 mpv 並連上 IPC；最多等 30 秒（低階 CPU 冷啟動很慢）。 */
  async start() {
    if (!this.available) throw new Error(`mpv not found: ${this.exe}`);
    if (this.proc && this.sock) return;          // 已經在跑且連著
    if (this.proc && !this.sock) {               // 行程還在但 IPC 斷了：收掉重開
      try { this.proc.kill(); } catch (_) {}
      this.proc = null;
    }
    const args = [
      '--idle=yes',
      '--no-terminal',
      '--force-window=yes',
      '--keep-open=no',
      '--no-input-default-bindings',
      '--no-osd-bar',
      '--sub-auto=no',
      ...(this.onTop ? ['--ontop'] : []),
      '--no-auto-window-resize',   // 不要在載入影片時自己改視窗大小（會蓋掉 control-bar.ps1 擺好的位置）
      '--volume=85',
      `--input-ipc-server=${this.pipe}`,
    ];
    if (this.windowRect) {
      const r = this.windowRect;
      args.push('--no-border', '--no-window-dragging', `--geometry=${r.width}x${r.height}+${r.x}+${r.y}`);
    } else {
      if (this.fullscreen) args.push('--fullscreen');
      if (this.borderless) args.push('--no-border', '--no-window-dragging');
    }
    if (!this.osc) args.push('--no-osc');
    this.proc = spawn(this.exe, args, { stdio: 'ignore', windowsHide: false });
    this.proc.on('exit', (code, signal) => {
      this.lastExit = { code, signal };
      this.proc = null;
      this.started = false;
    });

    // 低階 CPU（如 Celeron N5105）冷啟動 100MB+ 的 mpv 要十幾秒。
    // 這裡**先等管道真的出現**再連 —— 直接反覆 net.connect 一個不存在的管道，
    // 在 Windows 上會卡住（實測第二次就再也不回來）。
    const deadline = Date.now() + 30000;
    let lastError = null;
    while (Date.now() < deadline) {
      if (!this.proc) {
        const code = this.lastExit ? this.lastExit.code : null;
        // 0xC0000135 = STATUS_DLL_NOT_FOUND：mpv 缺少相依的 DLL（常見是 d3dcompiler_*.dll）
        const missingDll = code === -1073741515 || code === 3221225781;
        throw new Error(`mpv exited right after start${code !== null ? ` (code ${code})` : ''}`
          + (missingDll ? ' — missing DLL (0xC0000135), check mpv\\*.dll' : ''));
      }
      if (this.#pipeExists()) {
        try {
          await this.#connect();
          const v = await this.command(['get_property', 'mpv-version']);
          // 成功時 error 欄位的值是字串 "success"
          if (v && (v.error === 'success' || !v.error)) { this.started = true; return; }
          lastError = new Error(`mpv-version query failed: ${JSON.stringify(v && v.error)}`);
        } catch (error) { lastError = error; }
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    // 握手失敗就把殘留的 mpv 關掉，不要留一個「No file」的空視窗
    if (this.proc) { try { this.proc.kill(); } catch (_) {} this.proc = null; }
    throw new Error('mpv IPC not responding' + (lastError ? `: ${lastError.message}` : ''));
  }

  /** 管道是否已由 mpv 建立（比 net.connect 安全：不會卡住）。 */
  #pipeExists() {
    try { return fs.existsSync(this.pipe); } catch (_) { return false; }
  }

  #connect() {
    return new Promise((resolve, reject) => {
      if (this.sock) return resolve();
      const sock = net.connect(this.pipe);
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('IPC connect timeout')); }, 1500);
      sock.once('connect', () => { clearTimeout(timer); this.sock = sock; this.#attach(sock); resolve(); });
      sock.once('error', (error) => { clearTimeout(timer); this.sock = null; reject(error); });
    });
  }

  #attach(sock) {
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      this.buffer += chunk;
      let index;
      while ((index = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.request_id && this.pending.has(msg.request_id)) {
          const { resolve } = this.pending.get(msg.request_id);
          this.pending.delete(msg.request_id);
          resolve(msg);
        }
        // 只有「真的播到結尾」才算換歌。換檔／stop 也會送 end-file（reason=stop），
        // 不區分的話每次切歌都會多跳一首。
        if (msg.event === 'end-file' && msg.reason === 'eof') {
          if (!this.eof && typeof this.onEnd === 'function') { this.eof = true; this.onEnd(); }
        }
        if (msg.event === 'start-file') this.eof = false;
      }
    });
    sock.on('close', () => { this.sock = null; });
  }

  command(commandArray, timeout = 4000) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error('mpv IPC not connected'));
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('mpv command timeout')); }, timeout);
      this.pending.set(id, { resolve: (msg) => { clearTimeout(timer); resolve(msg); } });
      this.sock.write(JSON.stringify({ command: commandArray, request_id: id }) + '\n');
    });
  }

  async setProperty(name, value) { return this.command(['set_property', name, value]); }
  async getProperty(name) {
    const res = await this.command(['get_property', name]);
    // mpv 的 JSON IPC 成功時回的是 {"error":"success"}，不是沒有 error 欄位
    if (!res || (res.error && res.error !== 'success')) return null;
    return res.data;
  }

  /**
   * 播放檔案。
   *
   * 注意兩個坑（都是實測踩出來的）：
   *  1. 路徑**不要**手動把反斜線加倍 —— command() 已經 JSON.stringify 過，
   *     再轉義一次會變成無效路徑，mpv 直接回 success 但其實沒載入。
   *  2. loadfile 的選項字串很挑（`pause=no`、`audio-file=...` 都回 invalid parameter），
   *     所以外部伴奏改用 `audio-add` 事後附加，會變成第 3 條音軌。
   */
  async play(file, { accompaniment = null, volume = 85 } = {}) {
    await this.start();
    this.eof = true;                       // 換檔期間先關掉，避免舊檔的 end-file 觸發續播
    await this.command(['loadfile', file, 'replace']);
    if (accompaniment) {
      await this.command(['audio-add', accompaniment]).catch((error) => {
        console.error('[mpv] audio-add failed', error.message);
      });
    }
    await this.setProperty('volume', volume).catch(() => {});
    return true;
  }

  // 播放器沒在跑時，這些操作應該安靜地什麼都不做，而不是讓 API 回 500
  async pause() { return this.setProperty('pause', true).catch(() => {}); }
  async resume() { return this.setProperty('pause', false).catch(() => {}); }
  async seek(seconds) { return this.command(['seek', Math.max(0, Math.floor(seconds)), 'absolute']).catch(() => {}); }
  async setVolume(percent) { return this.setProperty('volume', Math.max(0, Math.min(100, percent))).catch(() => {}); }

  /** 切換音軌：aid 可為 mpv 的 track id。 */
  async setAudioTrack(id) { return this.setProperty('aid', Number(id)).catch(() => {}); }

  /** 附加一個字幕檔並選取（字幕檔名跟影片不完全一致時由 server 比對後指定）。 */
  async addSubtitle(file) {
    return this.command(['sub-add', file, 'select']).catch(() => {});
  }

  /** 置頂開關（mini 模式要關掉，免得蓋住其他視窗）。 */
  async setOntop(on) {
    return this.setProperty('ontop', !!on).catch(() => {});
  }

  /** 顯示／隱藏字幕（CC 開關）。 */
  async setSubtitleVisible(visible) {
    return this.setProperty('sub-visibility', !!visible).catch(() => {});
  }

  /** 回傳 { playing, position, duration, audioTracks, subtitleTracks, subtitleVisible } */
  async status() {
    if (!this.sock) return null;
    try {
      const [pause, position, duration, idle, trackList, subVisible, sid] = await Promise.all([
        this.getProperty('pause'),
        this.getProperty('time-pos'),
        this.getProperty('duration'),
        this.getProperty('idle-active'),
        this.getProperty('track-list'),
        this.getProperty('sub-visibility'),
        this.getProperty('sid'),
      ]);
      const pick = (type) => (Array.isArray(trackList)
        ? trackList.filter((t) => t.type === type).map((t) => ({
          id: t.id, language: t.lang || '', title: t.title || '', codec: t.codec || '',
          external: !!t.external,
        }))
        : []);
      return {
        state: idle ? 'stopped' : (pause ? 'paused' : 'playing'),
        time: typeof position === 'number' ? position : 0,
        length: typeof duration === 'number' ? duration : 0,
        audioTracks: pick('audio'),
        subtitleTracks: pick('sub'),
        subtitleVisible: !!subVisible,
        subtitleId: sid === undefined ? null : sid,
      };
    } catch (_) { return null; }
  }

  async stop() {
    try { await this.command(['stop']); } catch (_) {}
    this.eof = true;
  }

  async shutdown() {
    try { await this.command(['quit']); } catch (_) {}
    if (this.sock) { try { this.sock.destroy(); } catch (_) {} this.sock = null; }
    if (this.proc) { try { this.proc.kill(); } catch (_) {} this.proc = null; }
    this.started = false;
  }

  static audioTracks(status) { return status?.audioTracks || []; }
}

module.exports = { MpvPlayer };






