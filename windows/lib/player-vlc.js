'use strict';
/**
 * 原生播放：VLC。
 *
 * 為什麼不用瀏覽器：HTML5 <video> 沒有切換音軌的 API，KTV 的「原唱／伴唱」雙軌
 * 切不了；VLC 可以指定 audio track，也能用 --input-slave 疊一條外部 MP3 伴奏。
 *
 * 實作方式：**每首歌一個 VLC 程序**（`--play-and-exit`）
 *  - 控制面走 VLC 內建 HTTP 介面 /requests/status.json
 *  - 播完偵測 = 程序結束事件（比輪詢狀態可靠）
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');

class VlcPlayer {
  /**
   * @param {object} options
   * @param {string} options.exe        vlc.exe 路徑
   * @param {number} options.port       HTTP 介面埠
   * @param {string} options.password   HTTP 介面密碼
   * @param {Function} options.onEnd    播完回呼
   */
  constructor({ exe, port = 8099, password = 'maidong', onEnd = null, fullscreen = true }) {
    this.exe = exe;
    this.port = port;
    this.password = password;
    this.onEnd = onEnd;
    this.fullscreen = fullscreen;
    this.proc = null;
    this.base = `http://127.0.0.1:${port}`;
    this.auth = 'Basic ' + Buffer.from(`:${password}`).toString('base64');
  }

  get available() { return !!(this.exe && fs.existsSync(this.exe)); }
  get running() { return !!this.proc; }

  async #raw(commandPath, timeout = 3000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(this.base + commandPath, { headers: { Authorization: this.auth }, signal: controller.signal });
      return JSON.parse(await res.text());
    } finally { clearTimeout(timer); }
  }

  async status() { try { return await this.#raw('/requests/status.json'); } catch (_) { return null; } }

  async command(name, params = {}) {
    const search = new URLSearchParams({ command: name, ...params });
    return this.#raw('/requests/status.json?' + search.toString());
  }

  /**
   * 播放一個檔案（會先關掉上一個 VLC 程序）。
   * @param {string} file 影片絕對路徑
   * @param {{accompaniment?: string|null, volume?: number}} options
   */
  async play(file, { accompaniment = null, volume = 85 } = {}) {
    if (!this.available) throw new Error(`VLC not found: ${this.exe}`);
    await this.stop();

    const args = [
      '-I', 'dummy',
      '--extraintf', 'http',
      '--http-port', String(this.port),
      '--http-password', this.password,
      '--http-host', '127.0.0.1',
      '--no-video-title-show',
      '--no-osd',
      '--no-one-instance',
      '--play-and-exit',
      '--volume', String(Math.round(Math.max(0, Math.min(100, volume)) * 2.56)),
    ];
    if (this.fullscreen) args.push('--fullscreen');
    if (accompaniment) args.push('--input-slave=' + accompaniment);
    args.push(file);

    const proc = spawn(this.exe, args, { stdio: 'ignore', windowsHide: true });
    this.proc = proc;
    proc.on('exit', () => {
      const wasCurrent = this.proc === proc;
      if (wasCurrent) this.proc = null;
      if (wasCurrent && typeof this.onEnd === 'function') this.onEnd();
    });

    for (let i = 0; i < 48; i++) {
      const st = await this.status();
      if (st) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('VLC HTTP interface not responding (playback may have started)');
  }

  async pause() { return this.command('pl_forcepause').catch(() => this.command('pl_pause')); }
  async resume() { return this.command('pl_forceresume').catch(() => this.command('pl_pause')); }
  async seek(seconds) { return this.command('seek', { val: String(Math.max(0, Math.floor(seconds))) }); }

  async setVolume(percent) {
    return this.command('volume', { val: String(Math.round(Math.max(0, Math.min(125, percent)) * 2.56)) });
  }

  /** 切換音軌（VLC 的 audio track id，通常第一條 = 1、第二條 = 2）。 */
  async setAudioTrack(id) { return this.command('audio_track', { val: String(id) }); }

  /** 停止播放。停掉時不會觸發 onEnd。 */
  async stop() {
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    try { proc.kill(); } catch (_) {}
    await new Promise((r) => setTimeout(r, 300));
  }

  async shutdown() { await this.stop(); }

  /** 從 status.json 取出音軌列表：[{id, codec, channels, language}] */
  static audioTracks(status) {
    const out = [];
    const category = status?.information?.category || {};
    for (const [key, info] of Object.entries(category)) {
      if (!/^Stream \d+$/.test(key) || !info || info.Type !== 'Audio') continue;
      out.push({
        id: Number(key.split(' ')[1]),
        codec: info.Codec || '',
        channels: info.Channels || '',
        language: info.Language || '',
      });
    }
    return out.sort((a, b) => a.id - b.id);
  }
}

module.exports = { VlcPlayer };
