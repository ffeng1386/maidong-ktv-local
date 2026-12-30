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
        return runCatching { IgebaApiClient.address(musicno).url }
            .onFailure { Log.w(TAG, "i歌霸取址失敗 編號=$musicno: ${it.message}") }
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
