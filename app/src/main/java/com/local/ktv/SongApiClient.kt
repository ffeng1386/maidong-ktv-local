package com.local.ktv

import android.content.Context
import android.os.Looper
import android.util.Log

/**
 * 歌曲取址：i歌霸（2026-12-29 換源，Muse 曲庫主機回 poison 錯檔已停用）。
 * 登入狀態由設置頁管理（[IgebaAccount]），取址前自動登入。
 */
object SongApiClient {
    private const val TAG = "SongApiClient"

    /** 最近一次取址失敗嘅真實原因（未登入/登入失敗/HTTP/服務器描述），俾 UI 顯示。 */
    @Volatile var lastError: String? = null
        private set

    @JvmStatic
    fun init(context: Context) {
        IgebaAccount.initialize(context)
    }

    @JvmStatic
    fun init(sn: String, mac: String) {}

    @JvmStatic
    fun getAuthToken(): String = ""

    @JvmStatic
    fun getSongDownloadUrl(musicno: String?): String? =
        musicno?.takeIf(String::isNotBlank)?.let { getSongDownloadUrl(it, "720", false) }

    @JvmStatic
    fun getSongDownloadUrl(musicno: String, resolution: String, h265: Boolean): String? {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            Log.w(TAG, "Synchronous request on main thread; i歌霸取址只許後台線程")
            return null
        }
        return getSongAddress(musicno)?.url
    }

    /** 取址連 VoiceChannel 一齊回，俾 Song 保存切原唱/伴唱用。 */
    @JvmStatic
    fun getSongAddress(musicno: String): IgebaApiClient.MediaAddress? {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            Log.w(TAG, "Synchronous request on main thread; i歌霸取址只許後台線程")
            return null
        }
        return runCatching { IgebaApiClient.address(musicno) }
            .onSuccess { lastError = null }
            .onFailure {
                lastError = it.message ?: "i歌霸取址失敗"
                Log.w(TAG, "i歌霸取址失敗 編號=$musicno: ${it.message}")
            }
            .getOrNull()
    }

    @JvmStatic
    fun clearTokenCache() {
        // i歌霸 session 由 IgebaAccount 管理，斷網恢復唔使清；保留接口兼容舊調用。
    }

    @JvmStatic
    fun resetSourceSession() {}

    @JvmStatic
    fun lastSongSourceHost(): String = "app.ige8.net"
}
