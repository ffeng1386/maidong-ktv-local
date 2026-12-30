package com.local.ktv

import android.util.Log
import com.liulishuo.okdownload.DownloadTask as OkDownloadTask
import com.liulishuo.okdownload.OkDownload
import com.liulishuo.okdownload.core.breakpoint.BreakpointInfo
import com.liulishuo.okdownload.core.cause.EndCause
import com.liulishuo.okdownload.core.cause.ResumeFailedCause
import com.liulishuo.okdownload.core.listener.DownloadListener2
import java.io.File
import java.util.Collections
import java.util.LinkedHashMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

object SongOkDownloadManager {
    private const val TAG = "SongDownload"
    const val MIN_VALID_FILE_SIZE = SongFileValidator.MIN_VALID_FILE_SIZE
    /** 网络恢复后最多自动重试几首（防止一次拉起过多并发下载）。 */
    private const val MAX_NETWORK_RETRY = 8
    private const val MAX_RETRY_COUNT = 3
    private const val STALL_TIMEOUT_MS = 25_000L

    interface DownloadCallback {
        fun onDownloadQueued(song: Song)
        fun onDownloadStart(song: Song)
        fun onDownloadProgress(song: Song, progress: Int)
        fun onDownloadReadyToPlay(song: Song)
        fun onDownloadComplete(song: Song, localPath: String)
        fun onDownloadFailed(song: Song, error: String)
    }

    private val tasks = ConcurrentHashMap<String, OkDownloadTask>()
    // ConcurrentHashMap.newKeySet() 是 API 24+（低版本 NoSuchMethodError）；
    // Collections.newSetFromMap 自 API 9 起可用，且返回普通 Set，add/remove/contains 均成立于 API 1。
    private val pending: MutableSet<String> =
        Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
    /** 真正下載中（佔並行名額）。之前 pending 喺下載開始就移除、tasks 從未填充，
     *  isDownloading 下載中回 false，可重複點同一首寫同一 partial 檔互相整壞。 */
    private val active: MutableSet<String> =
        Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
    private val callbacks = ConcurrentHashMap<String, DownloadCallback>()
    private val progress = ConcurrentHashMap<String, Int>()
    private val totalLengths = ConcurrentHashMap<String, Long>()
    private val forcedRetryReasons = ConcurrentHashMap<String, String>()
    private val manuallyCanceled: MutableSet<String> =
        Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
    private val io = Executors.newFixedThreadPool(2)
    /** 同時下載兩首；第三首起喺呢個池排隊（pending 狀態，UI 顯示等待下載）。
     *  限速約 440KB/s/連接，兩首並行各自有進度；再多會互相拖慢兼觸發服務器拒絕。 */
    private val downloadIo = Executors.newFixedThreadPool(2)
    private val watchdog = Executors.newSingleThreadScheduledExecutor()

    @JvmStatic
    fun getLocalFile(song: Song): File {
        val fileName = song.filename?.takeIf(String::isNotEmpty) ?: "${song.id}.ts"
        return File("${MuseDatabase.VIDEO_ROOT}/${MuseDatabase.CLOUD_SONG_DIR}", fileName)
    }

    @JvmStatic
    fun isDownloaded(song: Song): Boolean {
        val file = getLocalFile(song)
        if (file.exists()) {
            val inspection = SongFileValidator.inspect(file, SongFileValidator.requiresTransportStream(file))
            if (!inspection.valid) {
                Log.w(TAG, "Discarding invalid song file: ${file.absolutePath}, ${inspection.reason}")
                SongFileValidator.forget(file)
                file.delete()
                song.path = null
            }
        }
        val downloaded = file.exists()
        if (downloaded) {
            // Catalog rows may still contain their original cloud-songNNNN path.
            // Once the unified app directory has a verified file, it is the only
            // valid playback source regardless of the stale non-null catalog path.
            song.path = file.absolutePath
        }
        return downloaded
    }

    /**
     * 历史上的"注入广告副本清理"入口（MainActivity 启动时调用）。
     * 广告过滤已按需求全部移除: 现为 no-op, 不再扫描/删除任何本地文件。
     *
     * @return 恒为 0
     */
    @JvmStatic
    fun purgeInjectedAdDuplicatesOnce(context: android.content.Context): Int {
        return 0
    }

    @JvmStatic
    fun isDownloading(song: Song): Boolean {
        val key = songKey(song)
        return tasks.containsKey(key) || pending.contains(key) || active.contains(key)
    }

    @JvmStatic
    fun download(song: Song, callback: DownloadCallback?) {
        if (isDownloaded(song)) {
            val localFile = getLocalFile(song)
            Log.i(TAG, "Using verified local file: ${localFile.absolutePath}, ${localFile.length()} bytes")
            callback?.onDownloadComplete(song, localFile.absolutePath)
            return
        }
        val key = songKey(song)
        if (tasks.containsKey(key) || active.contains(key) || !pending.add(key)) {
            callback?.onDownloadStart(song)
            return
        }
        // 重新點歌清除舊取消標記，否則新下載一開始就俾舊標記殺死。
        manuallyCanceled.remove(key)
        callback?.let { callbacks[key] = it }
        progress[key] = progress[key] ?: 0
        callback?.onDownloadQueued(song)
        io.execute {
            try {
                var url = buildDownloadUrl(song)
                if (url.isEmpty()) {
                    // 首次下载偶发解析不到地址(JS 桥冷启动/节点瞬时抖动)。短暂退避后重试一次，
                    // 复现“手动重试即恢复”的体验，避免第一首歌一次性报失败。
                    Log.w(TAG, "First URL resolve failed for ${song.title}, retrying once")
                    Thread.sleep(1_200)
                    url = buildDownloadUrl(song, forceRefresh = true)
                }
                if (url.isEmpty()) {
                    pending.remove(key)
                    callbacks.remove(key)
                    // 取不到地址通常也是网络/源站不可达, 记下来供网络恢复后自动重试。
                    if (isNetworkFailure(null, 0)) networkFailed[key] = song
                    callback?.onDownloadFailed(song, "取址失敗：" + (SongApiClient.lastError ?: "无法生成下载地址"))
                } else {
                    startDownloadTask(song, url, callback, 0)
                }
            } catch (error: Throwable) {
                pending.remove(key)
                callbacks.remove(key)
                callback?.onDownloadFailed(song, "取址失敗：" + (error.message ?: "下载初始化失败"))
            }
        }
    }

    @JvmStatic
    fun cancelDownload(song: Song) {
        val key = songKey(song)
        manuallyCanceled.add(key)
        networkFailed.remove(key)
        tasks.remove(key)?.cancel()
        if (!active.contains(key)) {
            // 未真正開始（排隊/取址中）：直接清狀態；partial 保留俾續傳。
            pending.remove(key)
            callbacks.remove(key)
            progress.remove(key)
        }
        // 下載中：只落取消標記，下載線程自己停低並清狀態，唔喺度刪 partial
        // （線程仲寫緊，刪檔會整壞續傳進度）。partial 保留，重新點歌續傳。
        totalLengths.remove(key)
    }

    @JvmStatic
    fun getDownloadProgress(song: Song): Int = progress[songKey(song)] ?: 0

    /**
     * 网络恢复后自动重试「因网络原因失败」的下载（最多 [MAX_NETWORK_RETRY] 首）。
     *
     * 断网期间的失败大多是连不上/超时/HTTP 0，属于可恢复；恢复后重试一次，避免用户
     * 手动重新点歌。手动取消的歌不会进入这个集合。
     *
     * @return 实际发起重试的数量
     */
    @JvmStatic
    fun retryNetworkFailed(): Int {
        val retry = synchronized(networkFailed) {
            networkFailed.values.toList().also { networkFailed.clear() }
        }
        if (retry.isEmpty()) return 0
        val limited = retry.take(MAX_NETWORK_RETRY)
        Log.i(TAG, "network recovered, retrying ${limited.size} failed download(s)")
        io.execute {
            limited.forEach { song -> runCatching { download(song, callbacks[songKey(song)]) } }
        }
        return limited.size
    }

    /** 判断一个失败是否属于「网络原因」（断网/超时/连不上/HTTP 0）。 */
    private fun isNetworkFailure(realCause: Exception?, httpCode: Int): Boolean {
        if (!KtvNetworkMonitor.online) return true
        if (httpCode == 0) return true
        val cause = realCause ?: return false
        return cause is java.net.UnknownHostException ||
            cause is java.net.ConnectException ||
            cause is java.net.SocketTimeoutException ||
            cause is java.net.NoRouteToHostException ||
            cause is java.net.SocketException ||
            cause is javax.net.ssl.SSLException ||
            cause is java.io.EOFException ||
            cause is java.io.InterruptedIOException
    }

    private fun buildDownloadUrl(song: Song, forceRefresh: Boolean = false): String {
        // poison 错档检查: 缓存地址若系 poison/档名对唔上，清走重新取址，唔播错档。
        // i歌霸：SongNumber 喺 song.id；FileName 帶前綴唔可以直接用。
        val musicNoFromFile = song.filename?.removeSuffix(".ts")?.removeSuffix(".ls")?.takeIf { it.isNotBlank() }
        val musicNo = song.id?.takeIf { it.isNotBlank() } ?: musicNoFromFile
        // FileUrl 同登入 session 綁定、會過期，唔可以緩存重用，每次重新取址。
        song.downloadUrl = null
        val address = musicNo?.let { SongApiClient.getSongAddress(it) }
        if (address != null) song.sourceVoiceChannel = address.voiceChannel
        return address?.url.orEmpty().also { url ->
            // 请求源 = 本次点歌实际命中的源(JS 上报); 取不到时留空。
            val srcHost = SongApiClient.lastSongSourceHost()
            if (url.isNotEmpty()) {
                song.downloadUrl = url
                val cdnHost = runCatching { java.net.URI(url).host }.getOrNull() ?: "unknown"
                MiliLog.info(
                    "点歌编号=$musicNo 标题=${song.title} 请求源=$srcHost 状态=成功 urlHost=$cdnHost",
                )
            } else {
                Log.w(TAG, "Unable to get download URL: ${song.title}")
                MiliLog.error(
                    "点歌编号=$musicNo 标题=${song.title} 请求源=$srcHost 状态=失败 详情=${SongApiClient.lastError}",
                )
                ""
            }
        }
    }

    /**
     * i歌霸下載（同 hongxang 一致，2026-12-29 對照）：
     * - 先 probe bytes=0-63 判節點係 inclusive 定 exclusive 右端點，wireEnd 按節點調整；
     * - 下載請求只帶 Range + Accept-Encoding: identity，唔帶 UA/cookie，只認 206；
     * - 字節數以 Content-Range 為準，逐段讀滿聲明長度；
     * - 403 expired：NOTIFY_MYORDER → 重新取址 → re-probe，第 3 次先重新登入，最多 3 次。
     * 限速約 440KB/s，一首約 10 分鐘；進度按已下字節回報。
     */
    private fun startDownloadTask(song: Song, url: String, callback: DownloadCallback?, attempt: Int) {
        val key = songKey(song)
        val target = getLocalFile(song)
        val partial = File(target.parentFile, "${target.name}.download")
        target.parentFile?.mkdirs()
        callback?.let { callbacks[key] = it }
        // 並行上限兩首：呢度排隊等 downloadIo 名額，期間 pending 保持，UI 顯示等待下載。
        downloadIo.execute {
            val cb = callbacks[key]
            if (manuallyCanceled.contains(key)) {
                manuallyCanceled.remove(key)
                pending.remove(key)
                callbacks.remove(key)
                progress.remove(key)
                return@execute
            }
            pending.remove(key)
            active.add(key)
            try {
                cb?.onDownloadStart(song)
                var currentUrl = url
                var downloadedBytes = if (partial.exists()) partial.length() else 0L
                var total = -1L
                var exclusive = false
                var totalChanged = false
                var chunkFailures = 0
                var expiredAttempts = 0
                val chunk = 2L * 1024 * 1024
                val musicNo = song.id?.takeIf { it.isNotBlank() }

                // 一段 Range 請求：只帶 Range + Accept-Encoding，只認 206。
                fun block(start: Long, wireEnd: Long): Pair<ByteArray, Long> {
                    val connection =
                        java.net.URL(currentUrl).openConnection() as java.net.HttpURLConnection
                    try {
                        connection.connectTimeout = 15_000
                        connection.readTimeout = 60_000
                        connection.setRequestProperty("Range", "bytes=$start-$wireEnd")
                        connection.setRequestProperty("Accept-Encoding", "identity")
                        // 同唱吧 space 成功流程一致：下載帶 Indy UA（唱吧實測 65MB 全程成功）。
                        connection.setRequestProperty("User-Agent", IgebaApiClient.USER_AGENT)
                        val code = connection.responseCode
                        if (code != 206) {
                            val detail = runCatching {
                                connection.errorStream?.use { input ->
                                    val data = ByteArray(512)
                                    val count = input.read(data)
                                    if (count > 0) String(data, 0, count, Charsets.UTF_8) else ""
                                }
                            }.getOrNull().orEmpty()
                            throw ChunkHttpException(
                                code,
                                if (detail.contains("expired", true)) "URL expired"
                                else detail.trim().take(120).ifEmpty {
                                    connection.responseMessage.orEmpty()
                                },
                            )
                        }
                        val rangeHeader = connection.getHeaderField("Content-Range").orEmpty()
                        val match = Regex("bytes (\\d+)-(\\d+)/(\\d+)", RegexOption.IGNORE_CASE)
                            .matchEntire(rangeHeader.trim())
                            ?: throw java.io.IOException("分段響應缺少有效 Content-Range：$rangeHeader")
                        val rangeStart = match.groupValues[1].toLong()
                        val rangeEnd = match.groupValues[2].toLong()
                        val rangeTotal = match.groupValues[3].toLong()
                        require(rangeStart == start && rangeEnd >= rangeStart && rangeEnd < rangeTotal) {
                            "媒體分段範圍不一致：$rangeHeader 期望起點 $start"
                        }
                        val expected = (rangeEnd - rangeStart + 1).toInt()
                        val data = ByteArray(expected)
                        connection.inputStream.use { input ->
                            var at = 0
                            while (at < expected) {
                                if (manuallyCanceled.contains(key)) {
                                    throw java.io.IOException("下載已取消")
                                }
                                val n = input.read(data, at, expected - at)
                                if (n < 0) throw java.io.IOException("媒體分段不完整")
                                at += n
                            }
                            if (input.read() != -1) throw java.io.IOException("分段長度超出聲明範圍")
                        }
                        return data to rangeTotal
                    } finally {
                        connection.disconnect()
                    }
                }

                // probe 判 exclusive 節點 + 驗 MKV 魔數；回傳 probe 字節。
                fun probe(): ByteArray {
                    val (data, probeTotal) = block(0, 63)
                    // inclusive 回 64 字節（end=63），exclusive 回 63 字節（end=62）。
                    exclusive = when (data.size) {
                        64 -> false
                        63 -> true
                        else -> throw java.io.IOException("無法識別歌源分段協議：probe ${data.size} 字節")
                    }
                    if (total > 0 && total != probeTotal) {
                        throw java.io.IOException("更新地址後媒體長度發生變化")
                    }
                    if (data.size < 4 || data[0] != 0x1a.toByte() || data[1] != 0x45.toByte() ||
                        data[2] != 0xdf.toByte() || data[3] != 0xa3.toByte()
                    ) {
                        throw java.io.IOException("歌源返回的不是已驗證的 MKV 媒體")
                    }
                    total = probeTotal
                    return data
                }

                // 403 expired 恢復（hongxang IgebaDownloadRecovery）：最多 3 次，
                // 第 1/3 次 NOTIFY_MYORDER，第 3 次重新登入，每次重新取址 + re-probe。
                fun recoverExpired(error: ChunkHttpException): Boolean {
                    // 403（expired 或並行/限速被拒）、429、503 都係可恢復：
                    // 通知點歌 → 重新取址 → re-probe，退避重試，唔好幾次就終局失敗。
                    if ((error.code != 403 && error.code != 429 && error.code != 503) ||
                        expiredAttempts >= 12
                    ) return false
                    expiredAttempts++
                    Log.w(TAG, "i歌霸分段被拒 HTTP ${error.code} ${song.title}，恢復第 $expiredAttempts 次：${error.message}")
                    Thread.sleep(minOf(30_000L, 2_000L * expiredAttempts))
                    if (expiredAttempts == 3 || expiredAttempts == 8) IgebaAccount.forceRelogin()
                    if (musicNo != null) {
                        runCatching { IgebaApiClient.notifyOrder(musicNo) }
                    }
                    val fresh = buildDownloadUrl(song, forceRefresh = true)
                    if (fresh.isEmpty()) {
                        throw java.io.IOException(SongApiClient.lastError ?: "重新取址失敗")
                    }
                    currentUrl = fresh
                    probe()
                    return true
                }

                java.io.RandomAccessFile(partial, "rw").use { out ->
                    // 首次 probe（403 expired 走恢復流程）。
                    var probeBytes: ByteArray? = null
                    while (probeBytes == null) {
                        if (manuallyCanceled.contains(key)) {
                            manuallyCanceled.remove(key)
                            progress.remove(key)
                            callbacks.remove(key)
                            return@execute
                        }
                        try {
                            probeBytes = probe()
                        } catch (error: ChunkHttpException) {
                            if (!recoverExpired(error)) throw error
                        }
                    }
                    if (downloadedBytes > total || totalChanged) {
                        downloadedBytes = 0
                        out.setLength(0)
                        totalChanged = false
                    }
                    if (downloadedBytes == 0L) {
                        out.seek(0)
                        out.write(probeBytes)
                        downloadedBytes = probeBytes.size.toLong()
                    }
                    while (downloadedBytes < total) {
                        if (manuallyCanceled.contains(key)) {
                            manuallyCanceled.remove(key)
                            progress.remove(key)
                            callbacks.remove(key)
                            return@execute
                        }
                        try {
                            val stopExclusive = minOf(total, downloadedBytes + chunk)
                            val wireEnd = if (exclusive) stopExclusive else stopExclusive - 1
                            val (data, _) = block(downloadedBytes, wireEnd)
                            out.seek(downloadedBytes)
                            out.write(data)
                            downloadedBytes += data.size
                            chunkFailures = 0
                            expiredAttempts = 0
                            val value = (downloadedBytes * 100 / total).toInt().coerceIn(0, 98)
                            if (progress[key] != value) {
                                progress[key] = value
                                cb?.onDownloadProgress(song, value)
                            }
                        } catch (error: Exception) {
                            if (manuallyCanceled.contains(key)) continue
                            if (error is ChunkHttpException && recoverExpired(error)) continue
                            chunkFailures++
                            Log.w(
                                TAG,
                                "i歌霸分段失敗 ${song.title} at=$downloadedBytes/$total " +
                                    "try=$chunkFailures: ${error.message}",
                            )
                            if (chunkFailures > 12) throw error
                            if (chunkFailures % 3 == 0) {
                                // 地址可能已過期：重新取址 + re-probe 再續傳。
                                val fresh = buildDownloadUrl(song, forceRefresh = true)
                                if (fresh.isNotEmpty()) {
                                    currentUrl = fresh
                                    probe()
                                    if (totalChanged) {
                                        downloadedBytes = 0
                                        out.setLength(0)
                                        totalChanged = false
                                    }
                                }
                            }
                            if ((error as? ChunkHttpException)?.code == 416) {
                                // 續傳位置失效：截斷重下，probe 字節重新寫入。
                                downloadedBytes = 0
                                out.setLength(0)
                                val data = probe()
                                out.seek(0)
                                out.write(data)
                                downloadedBytes = data.size.toLong()
                            }
                            Thread.sleep(minOf(30_000L, 1_500L * chunkFailures))
                        }
                    }
                }
                progress[key] = 99
                cb?.onDownloadProgress(song, 99)
                finalizeDownload(song, null, target, partial, callbacks.remove(key), attempt)
            } catch (error: Throwable) {
                if (manuallyCanceled.remove(key)) {
                    progress.remove(key)
                    callbacks.remove(key)
                    return@execute
                }
                Log.w(TAG, "i歌霸下載失敗 ${song.title}: ${error.message}")
                if (attempt < MAX_RETRY_COUNT) {
                    retry(song, callbacks[key], attempt + 1, error.message ?: "download failed")
                } else {
                    pending.remove(key)
                    progress.remove(key)
                    if (isNetworkFailure(error as? Exception, 0)) networkFailed[key] = song
                    callbacks.remove(key)?.onDownloadFailed(
                        song,
                        "分段下載失敗（已下 ${partial.length()} 字節，進度保留，重新點歌續傳）：${error.message}",
                    )
                }
            } finally {
                active.remove(key)
            }
        }
    }

    private class ChunkHttpException(val code: Int, message: String) :
        java.io.IOException(message)

    private fun finalizeDownload(
        song: Song,
        task: OkDownloadTask?,
        target: File,
        partial: File,
        callback: DownloadCallback?,
        attempt: Int,
    ) {
        val key = songKey(song)
        try {
            var downloadedFile = task?.file ?: partial
            if (!downloadedFile.exists() || downloadedFile.length() < MIN_VALID_FILE_SIZE) {
                val size = downloadedFile.takeIf(File::exists)?.length() ?: 0L
                clearBrokenDownload(task, target)
                retryOrFail(song, callback, attempt, "file too small: $size", "下载文件异常，已自动清理")
                return
            }
            if (SongFileValidator.requiresTransportStream(target) && TsDecryptor.isEncrypted(downloadedFile)) {
                val decrypted = File(downloadedFile.parentFile, "${downloadedFile.name}.decrypted")
                decrypted.delete()
                val decryptedOk = TsDecryptor.decryptFile(downloadedFile, decrypted)
                val replaced = decryptedOk && downloadedFile.delete() && decrypted.renameTo(downloadedFile)
                if (!replaced) {
                    clearBrokenDownload(task, target)
                    retryOrFail(song, callback, attempt, "decrypt failed", "歌曲解密失败，异常文件已删除")
                    return
                }
                downloadedFile = task?.file ?: partial
            }
            val inspection = SongFileValidator.inspect(
                downloadedFile,
                SongFileValidator.requiresTransportStream(target),
            )
            if (!inspection.valid) {
                Log.w(TAG, "Rejecting downloaded media for ${song.title}: ${inspection.reason}")
                SongFileValidator.forget(downloadedFile)
                clearBrokenDownload(task, target)
                pending.remove(key)
                progress.remove(key)
                val message = inspection.durationMs?.let { duration ->
                    "服务器返回试听片段（${duration / 1000}秒），未保存也未加入已点"
                } ?: "下载文件不是有效歌曲视频，未保存也未加入已点"
                callback?.onDownloadFailed(song, message)
                return
            }
            if (target.exists() && !target.delete()) {
                pending.remove(key)
                progress.remove(key)
                callback?.onDownloadFailed(song, "无法替换旧的歌曲文件")
                return
            }
            if (!downloadedFile.renameTo(target)) {
                clearBrokenDownload(task, target)
                retryOrFail(song, callback, attempt, "rename failed", "下载文件落盘失败")
                return
            }
            pending.remove(key)
            progress.remove(key)
            networkFailed.remove(key)
            song.path = target.absolutePath
            callback?.onDownloadProgress(song, 100)
            callback?.onDownloadComplete(song, target.absolutePath)
        } catch (error: Throwable) {
            Log.e(TAG, "Finalizing download failed: ${song.title}", error)
            clearBrokenDownload(task, target)
            retryOrFail(song, callback, attempt, error.message ?: "finalize failed", "下载文件处理失败")
        }
    }

    private fun retryOrFail(
        song: Song,
        callback: DownloadCallback?,
        attempt: Int,
        reason: String,
        terminalMessage: String,
    ) {
        if (attempt < MAX_RETRY_COUNT) {
            retry(song, callback, attempt + 1, reason)
        } else {
            val key = songKey(song)
            pending.remove(key)
            progress.remove(key)
            callback?.onDownloadFailed(song, terminalMessage)
        }
    }

    private fun scheduleStallCheck(
        song: Song,
        task: OkDownloadTask,
        lastActivityAt: AtomicLong,
        attempt: Int,
    ) {
        watchdog.schedule({
            val key = songKey(song)
            if (tasks[key] !== task) return@schedule
            val idleMs = System.currentTimeMillis() - lastActivityAt.get()
            if (idleMs >= STALL_TIMEOUT_MS) {
                Log.w(TAG, "Download stalled for ${idleMs}ms: ${song.title}, attempt=$attempt")
                forcedRetryReasons[key] = "stalled for ${idleMs}ms"
                task.cancel()
            } else {
                scheduleStallCheck(song, task, lastActivityAt, attempt)
            }
        }, STALL_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    }

    private fun clearBrokenDownload(task: OkDownloadTask?, target: File) {
        if (task != null) runCatching { OkDownload.with().breakpointStore().remove(task.id) }
        val partial = task?.file ?: File(target.parentFile, "${target.name}.download")
        if (partial.absolutePath != target.absolutePath) partial.delete()
        File(partial.parentFile, "${partial.name}.decrypted").delete()
    }

    private fun retry(song: Song, callback: DownloadCallback?, attempt: Int, reason: String) {
        Log.w(TAG, "Retrying ${song.title}, attempt=$attempt, reason=$reason")
        val key = songKey(song)
        pending.add(key)
        callback?.let { callbacks[key] = it }
        callback?.onDownloadQueued(song)
        song.downloadUrl = null
        SongApiClient.clearTokenCache()
        io.execute {
            Thread.sleep((attempt * 750L).coerceAtMost(2_250L))
            val url = runCatching { buildDownloadUrl(song, forceRefresh = true) }.getOrDefault("")
            if (url.isEmpty()) {
                if (attempt < MAX_RETRY_COUNT) {
                    retry(song, callback, attempt + 1, "refresh download URL failed")
                } else {
                    pending.remove(key)
                    progress.remove(key)
                    callback?.onDownloadFailed(song, SongApiClient.lastError ?: "刷新下载地址失败")
                }
            } else {
                startDownloadTask(song, url, callback, attempt)
            }
        }
    }

    /** 因网络原因失败的歌曲（网络恢复后自动重试一次）。 */
    private val networkFailed = Collections.synchronizedMap(LinkedHashMap<String, Song>())

    private fun songKey(song: Song): String = song.id?.takeIf(String::isNotEmpty)
        ?: song.filename?.takeIf(String::isNotEmpty)
        ?: song.title.orEmpty()

}
