'use strict';
/**
 * 本地曲库：扫描配置的目錄，解析檔名為 歌手 / 歌名，提供搜尋。
 *
 * 檔名規則與 Android 版 Song.parseName() 一致：以 " - " 切分，前段為歌手、後段為歌名；
 * 沒有分隔符時整段視為歌名、歌手留空。
 */
const fs = require('node:fs');
const path = require('node:path');

const AUDIO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mp3', '.flac', '.wav', '.mov', '.m4v']);

/** 繁→簡單字對照表（OpenCC TSCharacters 精簡版），用於繁簡通吃搜尋。 */
function loadT2S(file) {
  const map = new Map();
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const row = line.trim().split(/\s+/);
      if (row.length >= 2 && row[0] && row[1]) map.set(row[0], row[1]);
    }
  } catch (_) { /* 沒有字表也能跑，只是不做繁簡轉換 */ }
  return map;
}

function toSimplified(text, t2sMap) {
  let out = '';
  for (const ch of String(text || '')) out += t2sMap.get(ch) || ch;
  return out;
}

/** 寬鬆比對：原文或簡體化後任一命中即算。 */
function looseIncludes(haystack, needle, t2sMap) {
  if (!needle) return true;
  const h = String(haystack || '').toLowerCase();
  const n = String(needle).toLowerCase();
  if (h.includes(n)) return true;
  const hs = toSimplified(h, t2sMap);
  const ns = toSimplified(n, t2sMap);
  return hs.includes(ns) || h.includes(ns) || hs.includes(n);
}

function parseName(base) {
  const name = base.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const idx = name.indexOf(' - ');
  if (idx > 0) {
    return { singer: name.slice(0, idx).trim(), title: name.slice(idx + 3).trim() };
  }
  return { singer: '', title: name };
}

class Library {
  constructor(roots, t2sMap) {
    this.roots = roots.filter(Boolean);
    this.t2sMap = t2sMap;
    this.songs = [];
  }

  /** 重新掃描所有根目錄，回傳歌曲數。 */
  scan() {
    const songs = [];
    for (const root of this.roots) {
      const abs = path.resolve(root);
      if (!fs.existsSync(abs)) continue;
      this.#walk(abs, abs, songs);
    }
    songs.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
    this.songs = songs;
    return songs.length;
  }

  #walk(dir, root, out) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { this.#walk(full, root, out); continue; }
      const ext = path.extname(entry.name).toLowerCase();
      if (!AUDIO_EXT.has(ext)) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      const { singer, title } = parseName(entry.name);
      // 外部伴奏：同名的 .mp3/.flac/.wav 放在影片旁邊（雙軌切換用）
      let accompaniment = null;
      for (const audioExt of ['.mp3', '.flac', '.wav', '.m4a']) {
        const candidate = full.slice(0, full.length - ext.length) + audioExt;
        if (fs.existsSync(candidate)) { accompaniment = path.relative(root, candidate).split(path.sep).join('/'); break; }
      }
      out.push({
        id: 'local:' + rel,
        title: title || entry.name,
        singer,
        language: this.#inferLanguage(full),
        category: '本地',
        remote: false,
        ext,
        accompaniment,
        size: (() => { try { return fs.statSync(full).size; } catch (_) { return 0; } })(),
      });
    }
  }

  #inferLanguage(fullPath) {
    const p = fullPath.toLowerCase();
    if (/粤语|粵語|cantonese|yue/.test(p)) return '粤语';
    if (/英语|英文|english/.test(p)) return '英语';
    if (/日语|日文|japanese/.test(p)) return '日语';
    if (/韩语|韓語|korean/.test(p)) return '韩语';
    if (/国语|國語|mandarin|华语|華語/.test(p)) return '国语';
    return '';
  }

  /** 依 id 取歌曲（含實體路徑）。 */
  get(id) {
    const rel = String(id || '').replace(/^local:/, '');
    for (const root of this.roots) {
      const abs = path.resolve(root, rel);
      if (fs.existsSync(abs)) {
        const song = this.songs.find((s) => s.id === 'local:' + rel);
        const base = song || { id: 'local:' + rel, title: path.basename(rel), singer: '' };
        const accompaniment = base.accompaniment ? path.resolve(root, base.accompaniment) : null;
        return { ...base, path: abs, accompanimentPath: accompaniment && fs.existsSync(accompaniment) ? accompaniment : null };
      }
    }
    return null;
  }

  /** 搜尋本地歌曲；keyword 為空時回傳全部。 */
  search(keyword, offset = 0, limit = 20) {
    const kw = String(keyword || '').trim();
    const matched = kw
      ? this.songs.filter((s) => looseIncludes(`${s.title} ${s.singer}`, kw, this.t2sMap))
      : this.songs;
    return {
      songs: matched.slice(offset, offset + limit),
      total: matched.length,
      hasMore: offset + limit < matched.length,
    };
  }
}

module.exports = { Library, loadT2S, toSimplified, looseIncludes, parseName };
