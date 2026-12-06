#!/usr/bin/env node
'use strict';
/**
 * 雲端曲庫 CLI —— 用來在搬機前先確認「曲庫 + 取址 + 解密」這條鏈能不能通。
 *
 *   runtime\node.exe cloud-cli.js sync              # 下載/更新 muse.db（約 440MB → 1.04GB）
 *   runtime\node.exe cloud-cli.js stat              # 看目前曲庫版本與歌曲數
 *   runtime\node.exe cloud-cli.js search 告白气球    # 搜歌名
 *   runtime\node.exe cloud-cli.js singer 周杰伦      # 搜歌手
 *   runtime\node.exe cloud-cli.js hot               # 熱歌榜
 *   runtime\node.exe cloud-cli.js fetch 7530462     # 取址 + 下載 + 解密，印出檔案路徑
 */
const path = require('node:path');
const fs = require('node:fs');
const { CloudLibrary } = require('./lib/cloud');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cloud-song');
const DB_PATH = path.join(DATA_DIR, 'muse.db');

const cloud = new CloudLibrary({ dbPath: DB_PATH, cacheDir: CACHE_DIR });
const [command, ...rest] = process.argv.slice(2);

function fmt(song) {
  const singer = song.singer_names || '';
  return `${song.name}${singer ? ' — ' + singer : ''}  [${song.filename}]  id=${song.id}`;
}

(async () => {
  switch (command) {
    case 'sync': {
      const version = await cloud.sync({
        onProgress: (pct, note) => process.stdout.write(`\r${String(pct).padStart(3)}% ${note || ''}          `),
      });
      process.stdout.write('\n');
    console.log('version:', version, '| file:', DB_PATH);
      break;
    }
    case 'stat': {
      if (!cloud.available) { console.log('no library yet, run: node cloud-cli.js sync'); return; }
      const db = cloud.open();
      const songs = db.prepare('SELECT COUNT(*) c FROM songs').get().c;
      const singers = db.prepare('SELECT COUNT(*) c FROM singers').get().c;
      console.log('version:', cloud.version() || '(unknown)', '| songs:', songs, '| singers:', singers);
      console.log('size:', (fs.statSync(DB_PATH).size / 1048576).toFixed(0), 'MB');
      break;
    }
    case 'search': {
      const rows = cloud.searchSongs(rest.join(' '), { limit: 10 });
      console.log(`found ${rows.length}:`);
      rows.forEach((r) => console.log('  ' + fmt(r)));
      break;
    }
    case 'singer': {
      const rows = cloud.searchBySinger(rest.join(' '), { limit: 10 });
      console.log(`found ${rows.length}:`);
      rows.forEach((r) => console.log('  ' + fmt(r)));
      break;
    }
    case 'hot': {
      cloud.hot({ limit: 10 }).forEach((r) => console.log('  ' + fmt(r)));
      break;
    }
    case 'slim': {
      // 瘦身：muse.db 的 988MB 裡有約 700MB 是 Muse App 建的複合索引，本專案一條都用不到。
      // 砍掉用不到的表與索引、只留查詢真正需要的幾個，再 VACUUM 把空間還給檔案系統。
      const { DatabaseSync } = require('node:sqlite');
      const backup = DB_PATH + '.bak';
      if (!fs.existsSync(backup)) {
        console.log(`備份 ${backup} ...`);
        fs.copyFileSync(DB_PATH, backup);
      }
      const before = fs.statSync(DB_PATH).size;
      const db = new DatabaseSync(DB_PATH);

      for (const table of ['albums', 'movies', 'playlists', 'playlist_songs', 'tag_groups', 'tag_relations']) {
        try { db.exec(`DROP TABLE IF EXISTS "${table}"`); } catch (error) { console.warn(`  跳過 ${table}: ${error.message}`); }
      }

      const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all();
      console.log(`移除 ${indexes.length} 個既有索引...`);
      for (const { name } of indexes) db.exec(`DROP INDEX IF EXISTS "${name}"`);

      console.log('建立精簡索引...');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_songs_name_trim ON songs(name_trim);
        CREATE INDEX IF NOT EXISTS idx_songs_name_cap  ON songs(name_cap);
        CREATE INDEX IF NOT EXISTS idx_songs_name_full ON songs(name_full);
        CREATE INDEX IF NOT EXISTS idx_songs_filename  ON songs(filename);
        CREATE INDEX IF NOT EXISTS idx_songs_tid       ON songs(tid);
        CREATE INDEX IF NOT EXISTS idx_songs_rec       ON songs(rec_score DESC, local_hot_score DESC, hot_score DESC);
        CREATE INDEX IF NOT EXISTS idx_songs_hot       ON songs(hot_score DESC);
        CREATE INDEX IF NOT EXISTS idx_ssr_singer      ON song_singer_relations(singer_id);
        CREATE INDEX IF NOT EXISTS idx_ssr_song        ON song_singer_relations(song_id);
        CREATE INDEX IF NOT EXISTS idx_singers_area    ON singers(area, type, hot_score DESC);
        CREATE INDEX IF NOT EXISTS idx_singers_trim    ON singers(name_trim);
        CREATE INDEX IF NOT EXISTS idx_singers_cap     ON singers(name_cap);
        CREATE INDEX IF NOT EXISTS idx_singers_area_cap ON singers(area, type, name_cap);
        CREATE INDEX IF NOT EXISTS idx_singers_group    ON singers(area, type, name_trim);
      `);

      console.log('VACUUM...');
      db.exec('VACUUM');
      db.close();

      const after = fs.statSync(DB_PATH).size;
      console.log(`slim: ${(before / 1024 / 1024).toFixed(0)} MB -> ${(after / 1024 / 1024).toFixed(0)} MB (省 ${((before - after) / 1024 / 1024).toFixed(0)} MB)`);
      console.log('備份保留在 muse.db.bak，確認沒問題可以刪掉');
      break;
    }

    case 'counts': {
      // 產生「每位歌手的歌曲數」統計檔（掃 78 萬筆關聯約 20 秒，所以只做一次）
      const t0 = Date.now();
      const rows = cloud.open().prepare(
        'SELECT singer_id, COUNT(*) AS c FROM song_singer_relations WHERE deleted_at IS NULL GROUP BY singer_id',
      ).all();
      const file = path.join(DATA_DIR, 'singer-song-counts.json');
      fs.writeFileSync(file, JSON.stringify(rows.map((r) => [r.singer_id, r.c])));
      console.log(`counts: ${rows.length} singers -> ${file} (${Date.now() - t0}ms)`);
      break;
    }

    case 'fetch': {
      const musicno = rest[0];
      if (!musicno) { console.log('usage: node cloud-cli.js fetch <musicno>'); return; }
      console.log('resolving...');
      const url = await cloud.resolveUrl(musicno);
      console.log('url:', url);
      const file = await cloud.ensurePlayable({ filename: `${musicno}.ts` }, {
        onProgress: (pct, note) => process.stdout.write(`\r${String(pct).padStart(3)}% ${note || ''}          `),
      });
      process.stdout.write('\n');
      const size = (fs.statSync(file.path).size / 1048576).toFixed(1);
      const head = Buffer.alloc(1);
      const fd = fs.openSync(file.path, 'r');
      fs.readSync(fd, head, 0, 1, 0);
      fs.closeSync(fd);
      console.log(`file: ${file.path}  ${size}MB  cached=${file.cached}  ts_sync=${head[0] === 0x47 ? 'OK' : 'FAIL'}`);
      break;
    }
    default:
      console.log('commands: sync | stat | search <kw> | singer <name> | hot | fetch <musicno>');
  }
})().catch((error) => { console.error('\nFAILED:', error.message); process.exit(1); });




