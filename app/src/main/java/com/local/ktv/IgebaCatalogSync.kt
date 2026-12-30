package com.local.ktv

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import org.json.JSONObject
import java.io.File
import java.util.Locale

/**
 * i歌霸目錄同步：81,801 首導入本地 db，映射入現有 Muse schema
 * （songs/singers/song_singer_relations/playlists/playlist_songs/song_langs），
 * UI、搜尋、播放邏輯唔使改。失敗保留上一份目錄；本地已下載歌曲檔案唔受影響。
 */
object IgebaCatalogSync {
    private const val SIZE = 1000
    @Volatile private var pinyinChars: JSONObject? = null

    fun fetchRemoteVersion(): String? = runCatching {
        val r = IgebaApiClient.songs(1, 1)
        r.getJSONArray("List").getJSONObject(0).getString("SongNumber") + ":" +
            r.getJSONObject("Page").getString("RecordCount")
    }.getOrNull()

    fun download(context: Context, onProgress: (Int, String?) -> Unit): Result<File> = runCatching {
        loadPinyin(context)
        val version = fetchRemoteVersion() ?: error("無法連接 i歌霸目錄")
        val target = AppPaths.databaseFile
        target.parentFile?.mkdirs()
        val temporary = File(target.parentFile, "igeba_catalog.sync")
        temporary.delete()
        val db = SQLiteDatabase.openOrCreateDatabase(temporary, null)
        try {
            schema(db)
            val singerIds = linkedMapOf<String, String>()
            var totalSongs = 0
            db.beginTransaction()
            try {
                // 歌手（package type 1）
                pageAll({ page -> IgebaApiClient.packages(1, page, SIZE) }) { row, index, _, _ ->
                    val name = row.optString("SingerName")
                    val mark = row.optString("Mark")
                    val number = row.getString("SingerId")
                    if (name.isNotBlank()) singerIds[name] = number
                    insert(db, "singers", ContentValues().apply {
                        put("id", number)
                        put("name", name)
                        put("name_cap", initials(name))
                        put("name_len", name.count { it.isLetterOrDigit() })
                        put("name_full", fullPinyin(name))
                        put("name_trim", name)
                        put("image", row.optString("MidPicture").ifBlank { row.optString("SmallPicture") })
                        put("type", when {
                            "男" in mark -> "男歌手"
                            "女" in mark -> "女歌手"
                            else -> "组合"
                        })
                        put("area", listOf("大陆", "港台", "日韩", "欧美", "其他")
                            .firstOrNull { it in mark } ?: "其他")
                        put("rec_score", 1_000_000 - index)
                        put("hot_score", 1_000_000 - index)
                        put("local_hot_score", 0)
                    })
                }
                onProgress(10, "正在同步 i歌霸歌手")
                // 歌曲全量
                val languages = linkedSetOf<String>()
                pageAll({ page -> IgebaApiClient.songs(page, SIZE) }) { row, index, page, pages ->
                    putSong(db, row, index, singerIds)
                    row.optString("LanguageName").takeIf { it.isNotBlank() }?.let { languages += it }
                    totalSongs++
                    if (page % 5 == 0 || page == pages) {
                        onProgress(10 + page * 60 / pages.coerceAtLeast(1), "正在同步 i歌霸曲庫 $totalSongs 首")
                    }
                }
                languages.forEachIndexed { index, language ->
                    insert(db, "song_langs", ContentValues().apply {
                        put("id", "lang-$index")
                        put("name", language)
                        put("sort_no", index)
                    })
                }
                onProgress(75, "正在同步 i歌霸歌單")
                // 歌單 type 3 + 榜單 type 4
                var playlistIndex = 0
                for (type in listOf(3, 4)) {
                    val packages = mutableListOf<JSONObject>()
                    pageAll({ p -> IgebaApiClient.packages(type, p, SIZE) }) { row, _, _, _ ->
                        packages += row
                    }
                    packages.forEach { row ->
                        val number = row.getString(if (type == 3) "PlayId" else "RankId")
                        val title = row.optString(if (type == 3) "PlayTitle" else "RankTitle")
                        var count = 0
                        runCatching {
                            pageAll({ p ->
                                IgebaApiClient.songs(
                                    p, SIZE,
                                    JSONObject().put(
                                        "Package",
                                        JSONObject().put("Type", type).put("Id", number),
                                    ),
                                )
                            }) { song, order, _, _ ->
                                putSong(db, song, 2_000_000 + playlistIndex * SIZE + order, singerIds)
                                insert(db, "playlist_songs", ContentValues().apply {
                                    put("playlist_id", "igeba-$type-$number")
                                    put("song_id", song.getString("SongNumber"))
                                    put("sort_no", order)
                                    put("song_name", song.optString("SongName"))
                                    put("filename", song.optString("FileName"))
                                })
                                count++
                            }
                        }
                        insert(db, "playlists", ContentValues().apply {
                            put("id", "igeba-$type-$number")
                            put("name", title)
                            put("name_cap", initials(title))
                            put("name_full", fullPinyin(title))
                            put("image", row.optString("Picture"))
                            // 現有 UI：type=1 分類歌單、type=2 榜單
                            put("type", if (type == 4) 2 else 1)
                            put("rank_type", playlistIndex)
                            put("song_count", count)
                            put("rec_score", 1_000_000 - playlistIndex)
                            put("hot_score", 1_000_000 - playlistIndex)
                        })
                        playlistIndex++
                    }
                }
                insert(db, "meta", ContentValues().apply { put("key", "provider"); put("value", "igeba") })
                insert(db, "meta", ContentValues().apply { put("key", "remote_version"); put("value", version) })
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
            db.rawQuery("PRAGMA integrity_check", null).use {
                check(it.moveToFirst() && it.getString(0) == "ok") { "i歌霸目錄校驗失敗" }
            }
            check(totalSongs > 0) { "i歌霸目錄為空" }
            onProgress(95, "正在安裝 i歌霸曲庫")
        } catch (error: Throwable) {
            runCatching { db.close() }
            temporary.delete()
            throw error
        } finally {
            if (db.isOpen) db.close()
        }
        val backup = File(target.parentFile, "igeba_catalog.previous")
        backup.delete()
        if (target.exists()) check(target.renameTo(backup)) { "無法暫存上一份曲庫" }
        if (!temporary.renameTo(target)) {
            backup.renameTo(target)
            error("無法安裝 i歌霸曲庫")
        }
        backup.delete()
        File(target.parentFile, "db_version.txt").writeText(version)
        onProgress(100, "i歌霸曲庫就緒")
        target
    }

    private fun putSong(
        db: SQLiteDatabase,
        row: JSONObject,
        order: Int,
        singerIds: Map<String, String>,
    ) {
        val name = row.optString("SongName")
        val number = row.getString("SongNumber")
        val singer = row.optString("SingerName")
        insert(db, "songs", ContentValues().apply {
            put("id", number)
            put("tid", number)
            put("name", name)
            put("name_cap", initials(name))
            put("name_len", name.count { it.isLetterOrDigit() })
            put("name_full", fullPinyin(name))
            put("name_trim", name)
            put("album_name", row.optString("Album"))
            put("lang", row.optString("LanguageName").ifBlank { "国语" })
            put("rec_score", 2_000_000 - order)
            put("hot_score", 2_000_000 - order)
            put("local_hot_score", 0)
            put("path", "")
            put("filename", row.optString("FileName").ifBlank { "$number.mkv" })
            // accomp=0：雙音軌靠音軌選擇切換原唱/伴唱，唔行左右聲道模式
            put("accomp", 0)
            put("origin", "igeba")
            put("filename_prefix", number)
        })
        (listOf(singer) + singer.split(Regex("[/、&]+"))).distinct().forEach { part ->
            singerIds[part.trim()]?.let { singerId ->
                insert(db, "song_singer_relations", ContentValues().apply {
                    put("song_id", number)
                    put("singer_id", singerId)
                })
            }
        }
    }

    private fun pageAll(request: (Int) -> JSONObject, consume: (JSONObject, Int, Int, Int) -> Unit) {
        var page = 1
        var pages = 1
        do {
            val result = request(page)
            pages = result.optJSONObject("Page")?.optInt("PageCount", 1)?.coerceAtLeast(1) ?: 1
            val list = result.getJSONArray("List")
            repeat(list.length()) {
                consume(list.getJSONObject(it), (page - 1) * SIZE + it, page, pages)
            }
            page++
        } while (page <= pages)
    }

    private fun insert(db: SQLiteDatabase, table: String, values: ContentValues) {
        db.insertWithOnConflict(table, null, values, SQLiteDatabase.CONFLICT_IGNORE)
    }

    private fun loadPinyin(context: Context) {
        if (pinyinChars != null) return
        pinyinChars = runCatching {
            JSONObject(
                context.assets.open("pinyin_chars.json").bufferedReader(Charsets.UTF_8)
                    .use { it.readText() },
            )
        }.getOrDefault(JSONObject())
    }

    private fun fullPinyin(name: String): String {
        val chars = pinyinChars ?: return name.uppercase(Locale.ROOT)
        return name.map { chars.optString(it.toString(), it.toString()) }
            .joinToString("").uppercase(Locale.ROOT)
    }

    private fun initials(name: String): String {
        val chars = pinyinChars ?: return name.uppercase(Locale.ROOT)
        return name.map { chars.optString(it.toString(), it.toString()).take(1) }
            .joinToString("").uppercase(Locale.ROOT)
    }

    private fun schema(db: SQLiteDatabase) {
        listOf(
            "CREATE TABLE songs(id TEXT PRIMARY KEY,deleted_at INTEGER,tid TEXT,name TEXT,name_cap TEXT,name_len INTEGER,name_full TEXT,name_trim TEXT,album_id TEXT,album_name TEXT,lang TEXT,rec_score INTEGER,hot_score INTEGER,local_hot_score INTEGER,path TEXT,filename TEXT,codec TEXT,original TEXT,origin TEXT,accomp TEXT,mv_type TEXT,volume TEXT,lyrics TEXT,filename_prefix TEXT,tags_str TEXT,disk_id TEXT,click_at INTEGER,available INTEGER,o_mode_channels_str TEXT)",
            "CREATE TABLE singers(id TEXT PRIMARY KEY,deleted_at INTEGER,tid TEXT,name TEXT,name_cap TEXT,name_len INTEGER,name_full TEXT,name_trim TEXT,image TEXT,type TEXT,area TEXT,rec_score INTEGER,hot_score INTEGER,local_hot_score INTEGER,tags_str TEXT,is_gcw INTEGER)",
            "CREATE TABLE song_singer_relations(song_id TEXT,singer_id TEXT,deleted_at INTEGER,available INTEGER,o_mode_channels_str TEXT,PRIMARY KEY(song_id,singer_id))",
            "CREATE TABLE playlists(id TEXT PRIMARY KEY,deleted_at INTEGER,name TEXT,name_cap TEXT,name_full TEXT,image TEXT,type INTEGER,rank_type INTEGER,is_hq INTEGER,song_count INTEGER,update_date TEXT,rec_score INTEGER,hot_score INTEGER)",
            "CREATE TABLE playlist_songs(playlist_id TEXT,song_id TEXT,sort_no INTEGER,song_name TEXT,filename TEXT,deleted_at INTEGER,available INTEGER,o_mode_channels_str TEXT,PRIMARY KEY(playlist_id,song_id))",
            "CREATE TABLE song_langs(id TEXT PRIMARY KEY,deleted_at INTEGER,name TEXT,sort_no INTEGER)",
            "CREATE TABLE tag_groups(id TEXT PRIMARY KEY,deleted_at INTEGER,name TEXT,type INTEGER,sort_no INTEGER,tags TEXT)",
            "CREATE TABLE global_confs(cdn_path TEXT)",
            "CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
            "CREATE INDEX idx_songs_rec ON songs(rec_score DESC,local_hot_score DESC,hot_score DESC)",
            "CREATE INDEX idx_songs_cap ON songs(name_cap)",
            "CREATE INDEX idx_songs_full ON songs(name_full)",
            "CREATE INDEX idx_songs_lang ON songs(lang,rec_score DESC)",
            "CREATE INDEX idx_songs_len ON songs(name_len,rec_score DESC)",
            "CREATE INDEX idx_songs_filename ON songs(filename)",
            "CREATE INDEX idx_ssr_singer ON song_singer_relations(singer_id)",
            "CREATE INDEX idx_ssr_song ON song_singer_relations(song_id)",
            "CREATE INDEX idx_singers_name ON singers(name)",
            "CREATE INDEX idx_ps_playlist ON playlist_songs(playlist_id,sort_no)",
        ).forEach(db::execSQL)
    }
}
