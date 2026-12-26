'use strict';
/**
 * 本地曲庫：扫描配置的目錄，解析檔名為 歌手 / 歌名，提供搜尋。
 *
 * 檔名規則與 Android 版 Song.parseName() 一致：以 " - " 切分，前段為歌手、後段為歌名；
 * 沒有分隔符時整段視為歌名、歌手留空。
 *
 * 額外處理（Windows 版下載站常見命名）：
 *   周柏豪 - 純粹想哭_KTV_withMV.mp4     ← 主檔（影片）
 *   周柏豪 - 純粹想哭_純伴奏.mp3          ← 同一首的伴奏，掛到主檔上而不是獨立一首
 *   「_KTV_withMV」「_noMV」「_aligned」「_trimmed」「_雙軌」這類後綴不會進歌名。
 */
const fs = require('node:fs');
const path = require('node:path');

const AUDIO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mp3', '.flac', '.wav', '.mov', '.m4v', '.ts']);
const VIDEO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mov', '.m4v', '.ts']);

/** 只出現在檔名當「版本標記」、不該進歌名的詞（比對時一律轉小寫）。 */
const NOISE_TOKENS = new Set([
  'ktv', 'withmv', 'with', 'mv', 'nomv', 'no', 'aligned', 'trimmed', 'dual', 'original',
  '雙軌', '双轨', 'full', 'hd', 'fhd', 'uhd', '1080p', '720p', '4k', '8k',
  'official', 'video', 'music', 'mv版', '高清',
]);

/** 代表「這是伴奏音軌」的詞。 */
const ACCOMPANIMENT_TOKENS = new Set([
  '伴奏', '純伴奏', '纯伴奏', 'instrumental', 'karaoke', 'offvocal', 'off_vocal',
]);
/** 代表「這是原唱／人聲音軌」的詞。 */
const VOCAL_TOKENS = new Set(['原唱', '人聲', '人声', 'vocal']);

/**
 * 路徑上是否有任何一段是符號連結／junction（＝可能被導到根目錄之外）。
 * Windows 的 junction 用 realpath 不一定解得開（實測 Node 會原樣傳回），
 * 因此改為逐段 lstat，看到 reparse point 就當作不安全。
 */
function hasLinkOnPath(rootAbs, targetAbs) {
  const rel = path.relative(rootAbs, targetAbs);
  if (!rel) return false;
  const parts = rel.split(path.sep).filter(Boolean);
  let current = rootAbs;
  for (const part of parts) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); } catch (_) { return false; }
    if (stat.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * 取真實路徑。**必須用 .native 版本**：JS 版遇到 Windows junction 不會解開
 * （readlink 對 junction 回 EINVAL），實測會原樣傳回路徑，等於沒檢查。
 */
function realPathOf(target) {
  try { return fs.realpathSync.native(target); } catch (_) { return null; }
}

/**
 * 判斷 target 是否真的在 root 之內 —— 用來擋路徑穿越。
 * 1) 字面路徑先排除 ../、絕對路徑、跨磁碟；
 * 2) 再用真實路徑比對，擋掉 symlink／junction 指到根目錄外面的情況；
 * 3) 真實路徑取不到時，退而逐段 lstat 找符號連結。
 */
function isInside(root, target) {
  const rootAbs = path.resolve(root);
  const targetAbs = path.resolve(target);
  const rel = path.relative(rootAbs, targetAbs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;

  const realRoot = realPathOf(rootAbs);
  const realTarget = realPathOf(targetAbs);
  if (realRoot && realTarget) {
    const realRel = path.relative(realRoot, realTarget);
    return !!realRel && !realRel.startsWith('..') && !path.isAbsolute(realRel);
  }
  return !hasLinkOnPath(rootAbs, targetAbs);
}

/** 繁→簡單字對照表（OpenCC TSCharacters 精簡版），用於繁簡通吃搜尋。 */
function loadT2S(file) {
  const map = new Map();
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      const row = text.split(/\s+/);
      if (row.length >= 2) { if (row[0] && row[1]) map.set(row[0], row[1]); continue; }
      // 這份精簡字表每行是「繁體字＋簡體字」黏在一起（沒有分隔），例如「紅红」。
      const chars = [...text];
      if (chars.length === 2) map.set(chars[0], chars[1]);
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

/** 去掉字串結尾的版本標記（「... 雙軌」「... Official Music Video」），可連續剝離。 */
function stripNoiseTail(text) {
  let out = text;
  for (let guard = 0; guard < 12; guard++) {
    const match = /^(.*?)[\s\-–—_]+([^\s\-–—_]+)$/.exec(out);
    if (!match) break;
    if (!NOISE_TOKENS.has(match[2].toLowerCase())) break;
    out = match[1];
  }
  return out.trim();
}

/**
 * 解析單一檔名：回傳歌名、歌手、版本標記與角色（主檔／伴奏／原唱）。
 * @param {string} fileName 只有檔名的字串
 */
function analyzeName(fileName) {
  const base = fileName.replace(/\.[^.]+$/, '');
  // 「_」之後一律視為版本標記：周柏豪 - 純粹想哭_KTV_withMV
  const parts = base.split('_').map((s) => s.trim()).filter(Boolean);
  const head = parts.shift() || base;
  const modsRaw = parts.slice();               // 保留原大小寫，顯示在標題用
  const mods = parts.map((s) => s.toLowerCase());
  const lowerHead = head.toLowerCase();

  const has = (set) => mods.some((m) => set.has(m))
    || [...set].some((token) => lowerHead.includes(token));

  const accompaniment = has(ACCOMPANIMENT_TOKENS);
  const vocal = !accompaniment && has(VOCAL_TOKENS);

  let name = stripNoiseTail(head.replace(/_/g, ' '));
  let singer = '';
  let title = '';

  const dash = name.indexOf(' - ');
  if (dash > 0) {
    singer = name.slice(0, dash).trim();
    title = name.slice(dash + 3).trim();
  } else {
    // 沒有「歌手 - 歌名」時，退而求其次認「歌手【歌名】」這種寫法
    const bracket = /^(.*?)\s*[【\[](.+?)[】\]]/.exec(name);
    if (bracket && bracket[1].trim()) {
      singer = bracket[1].trim();
      title = bracket[2].trim();
    } else {
      title = name;
    }
  }

  title = stripNoiseTail(title) || title;
  return { singer, title, mods, modsRaw, accompaniment, vocal };
}

/**
 * 版本簽章：把 _KTV / _withMV / _aligned / _1080 這類標記當成「不同版本」，
 * 但排除伴奏／原唱這種「同一版本的不同音軌」標記。
 */
function versionSignature(info) {
  return (info.mods || [])
    .filter((m) => !ACCOMPANIMENT_TOKENS.has(m) && !VOCAL_TOKENS.has(m))
    .sort()
    .join('+');
}

/** 相容舊介面：只取歌手／歌名。 */
function parseName(base) {
  const { singer, title } = analyzeName(base);
  return { singer, title };
}

/** 同一首歌的多個檔案怎麼挑：影片優先，其次帶 MV 的版本，伴奏永遠排在最後。 */
function fileScore(candidate) {
  let score = 0;
  if (VIDEO_EXT.has(candidate.ext)) score += 100;
  if (candidate.mods.includes('withmv')) score += 10;
  if (candidate.mods.includes('nomv')) score += 5;
  if (candidate.mods.includes('aligned')) score -= 3;
  if (candidate.mods.includes('trimmed')) score -= 1;
  if (candidate.accompaniment) score -= 100;
  return score;
}

class Library {
  constructor(roots, t2sMap) {
    this.roots = roots.filter(Boolean);
    this.t2sMap = t2sMap;
    this.songs = [];
  }

  /** 重新掃描所有根目錄，回傳歌曲數。 */
  scan() {
    const files = [];                    // 每個檔案都是一首歌，不做任何合併
    for (const root of this.roots) {
      const abs = path.resolve(root);
      if (!fs.existsSync(abs)) continue;
      this.#walk(abs, abs, files);
    }
    this.songs = this.#buildSongs(files);
    return this.songs.length;
  }

  /** 走訪目錄，把每個支援的檔案收進清單。 */
  #walk(dir, root, files) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { this.#walk(full, root, files); continue; }
      const ext = path.extname(entry.name).toLowerCase();
      // 只收影片：mp3 / flac / wav 這些音訊檔（含純伴奏）不列進曲庫
      if (!VIDEO_EXT.has(ext)) continue;

      const info = analyzeName(entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      files.push({
        full,
        rel,
        ext,
        root,
        ...info,
        language: this.#inferLanguage(full),
        size: (() => { try { return fs.statSync(full).size; } catch (_) { return 0; } })(),
      });
    }
  }

  /** 每個群組挑一個主檔，伴奏音軌掛成 accompaniment。 */
  /** 一個檔案 = 一首歌（不合併、不去重）。 */
  #buildSongs(files) {
    const songs = [];
    const used = new Set();
    for (const file of files) {
      let id = 'local:' + file.rel;
      // 同一個 rel 出現在兩個根目錄時才會有衝突，補個序號避免撞 id
      if (used.has(id)) {
        let n = 2;
        while (used.has(`${id}#${n}`)) n++;
        id = `${id}#${n}`;
      }
      used.add(id);
      songs.push({
        id,
        // 版本標記顯示在標題上，不然同一首歌的多個檔案看起來一模一樣
        title: (file.modsRaw && file.modsRaw.length)
          ? `${file.title || file.rel} (${file.modsRaw.join(' ')})`
          : (file.title || file.rel),
        singer: file.singer,
        language: file.language,
        category: 'local',
        remote: false,
        ext: file.ext,
        accompaniment: null,
        size: file.size,
      });
    }
    songs.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
    return songs;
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

  /** 依 id 取歌曲（含實體路徑與伴奏路徑）。 */
  get(id) {
    const rel = String(id || '').replace(/^local:/, '');
    if (!rel) return null;
    for (const root of this.roots) {
      const abs = path.resolve(root, rel);
      if (!isInside(root, abs)) continue;      // 擋掉 ../ 或絕對路徑跳出曲庫根目錄
      if (fs.existsSync(abs)) {
        const song = this.songs.find((s) => s.id === 'local:' + rel);
        const base = song || { id: 'local:' + rel, title: path.basename(rel), singer: '' };
        const accompaniment = base.accompaniment ? path.resolve(root, base.accompaniment) : null;
        const accompanimentPath = accompaniment && fs.existsSync(accompaniment) && isInside(root, accompaniment)
          ? accompaniment
          : null;
        return { ...base, path: abs, accompanimentPath };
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

module.exports = { Library, loadT2S, toSimplified, looseIncludes, parseName, analyzeName, isInside };




