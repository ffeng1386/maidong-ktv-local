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
  constructor({ exe, pipeName = 'maidong-mpv', onEnd = null }) {
    this.exe = exe;
    this.pipe = `\\\\.\\pipe\\${pipeName}`;
    this.onEnd = onEnd;
    this.proc = null;
    this.sock = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.eof = false;
    this.started = false;
  }

  get available() { return !!(this.exe && fs.existsSync(this.exe)); }
  get running() { return !!this.proc; }

  /** 啟動 mpv 並連上 IPC；5 秒內沒握手成功就視為不可用。 */
  async start() {
    if (!this.available) throw new Error(`找不到 mpv: ${this.exe}`);
    if (this.proc) return;
    const args = [
      '--idle=yes',
      '--no-terminal',
      '--force-window=yes',
      '--keep-open=no',
      '--no-input-default-bindings',
      '--volume=85',
      `--input-ipc-server=${this.pipe}`,
    ];
    this.proc = spawn(this.exe, args, { stdio: 'ignore', windowsHide: false });
    this.proc.on('exit', () => { this.proc = null; this.started = false; });

    const deadline = Date.now() + 5000;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        await this.#connect();
        const v = await this.command(['get_property', 'mpv-version']);
        if (v && !v.error) { this.started = true; return; }
      } catch (error) { lastError = error; }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('mpv IPC 沒有回應' + (lastError ? `：${lastError.message}` : ''));
  }

  #connect() {
    return new Promise((resolve, reject) => {
      if (this.sock) return resolve();
      const sock = net.connect(this.pipe);
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('IPC 連線逾時')); }, 1500);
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
        if (msg.event === 'end-file') {
          if (!this.eof && typeof this.onEnd === 'function') { this.eof = true; this.onEnd(); }
        }
        if (msg.event === 'start-file') this.eof = false;
      }
    });
    sock.on('close', () => { this.sock = null; });
  }

  command(commandArray, timeout = 4000) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error('mpv IPC 未連線'));
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('mpv 指令逾時')); }, timeout);
      this.pending.set(id, { resolve: (msg) => { clearTimeout(timer); resolve(msg); } });
      this.sock.write(JSON.stringify({ command: commandArray, request_id: id }) + '\n');
    });
  }

  async setProperty(name, value) { return this.command(['set_property', name, value]); }
  async getProperty(name) {
    const res = await this.command(['get_property', name]);
    return res && !res.error ? res.data : null;
  }

  /**
   * 播放檔案。accompaniment 有值時用 per-file 選項 audio-file 疊上去。
   */
  async play(file, { accompaniment = null, volume = 85 } = {}) {
    await this.start();
    this.eof = false;
    const options = [];
    if (accompaniment) options.push('audio-file=' + accompaniment.replace(/\\/g, '\\\\'));
    options.push('pause=no');
    await this.command(['loadfile', file.replace(/\\/g, '\\\\'), 'replace', options.join(',')]);
    await this.setProperty('volume', volume).catch(() => {});
    return true;
  }

  async pause() { return this.setProperty('pause', true); }
  async resume() { return this.setProperty('pause', false); }
  async seek(seconds) { return this.command(['seek', Math.max(0, Math.floor(seconds)), 'absolute']).catch(() => {}); }
  async setVolume(percent) { return this.setProperty('volume', Math.max(0, Math.min(100, percent))).catch(() => {}); }

  /** 切換音軌：aid 可為 mpv 的 track id。 */
  async setAudioTrack(id) { return this.setProperty('aid', Number(id)).catch(() => {}); }

  /** 回傳 { playing, position, duration, audioTracks: [{id, lang, title}] } */
  async status() {
    if (!this.sock) return null;
    try {
      const [pause, position, duration, idle, trackList] = await Promise.all([
        this.getProperty('pause'),
        this.getProperty('time-pos'),
        this.getProperty('duration'),
        this.getProperty('idle-active'),
        this.getProperty('track-list'),
      ]);
      const audioTracks = Array.isArray(trackList)
        ? trackList.filter((t) => t.type === 'audio').map((t) => ({ id: t.id, language: t.lang || '', title: t.title || '', codec: t.codec || '' }))
        : [];
      return {
        state: idle ? 'stopped' : (pause ? 'paused' : 'playing'),
        time: typeof position === 'number' ? position : 0,
        length: typeof duration === 'number' ? duration : 0,
        audioTracks,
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
