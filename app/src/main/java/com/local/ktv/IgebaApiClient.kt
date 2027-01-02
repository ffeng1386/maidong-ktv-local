package com.local.ktv

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * i歌霸接口（2026-12-29 實測）：表單協議 VER/CMD/PARAMS(JSON)。
 * 搜尋游客可查；取址必須登入。UA 必須係官方 Delphi 客戶端 Indy 標識。
 */
object IgebaApiClient {
    const val CLOUD_URL = "http://app.ige8.net/cloud.php"
    const val ADDRESS_URL = "http://app.ige8.net/telnet.php"
    const val USER_AGENT = "Mozilla/3.0 (compatible; Indy Library)"

    fun post(command: String, params: JSONObject, address: Boolean = false): JSONObject {
        // 目錄查詢（cloud）可安全重試：分頁同步幾百次請求，偶發 403/超時唔應該
        // 成個同步失敗。登入/取址（address）唔重試，避免重複登入。
        var lastError: IOException? = null
        repeat(if (address) 1 else 3) { attempt ->
            try {
                return postOnce(command, params, address)
            } catch (error: IOException) {
                lastError = error
                if (attempt < 2) Thread.sleep(2_000L * (attempt + 1))
            }
        }
        throw lastError ?: IOException("i歌霸接口請求失敗")
    }

    private fun postOnce(command: String, params: JSONObject, address: Boolean): JSONObject {
        val form = linkedMapOf(
            "VER" to if (address) "10.0" else "6",
            "CMD" to command,
            "PARAMS" to params.toString(),
        )
        val body = form.entries.joinToString("&") {
            URLEncoder.encode(it.key, "UTF-8") + "=" + URLEncoder.encode(it.value, "UTF-8")
        }.toByteArray(Charsets.UTF_8)
        val connection = URL(if (address) ADDRESS_URL else CLOUD_URL).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 15_000
            connection.readTimeout = 40_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
            connection.setRequestProperty("User-Agent", USER_AGENT)
            IgebaAccount.attach(connection)
            connection.outputStream.use { it.write(body) }
            if (connection.responseCode !in 200..299) {
                val detail = runCatching {
                    connection.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                        ?.trim()?.take(120)
                }.getOrNull().orEmpty()
                throw IOException(
                    "i歌霸接口 $command HTTP ${connection.responseCode}" +
                        if (detail.isNotEmpty()) "：$detail" else "",
                )
            }
            IgebaAccount.receive(connection)
            val result = JSONObject(
                connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() },
            )
            if (result.has("Result") && result.optInt("Result") < 0) {
                throw IOException(
                    "i歌霸接口 $command 被拒（Result=${result.optInt("Result")}）：" +
                        result.optString("Description", "無說明"),
                )
            }
            return result
        } finally {
            connection.disconnect()
        }
    }

    data class MediaAddress(
        val songNumber: String,
        val url: String,
        val voiceChannel: Int,
        val rightsCode: Int,
        val reason: String,
    )

    /** 取下載地址：每首先 NOTIFY_MYORDER 再取址（授權綁當前點歌，第二首唔通知會被拒）；
     *  取址失敗/403/空 FileUrl 即強制重登一次再取，唔等恢復第 3 次。 */
    fun address(songNumber: String): MediaAddress {
        require(songNumber.matches(Regex("\\d{1,16}"))) { "取址階段失敗：缺少有效的 i歌霸歌曲編號" }
        var userId = IgebaAccount.ensureLoggedIn()
        repeat(2) { attempt ->
            try {
                notifyOrder(songNumber)
            } catch (error: IOException) {
                if (attempt == 0 && isAuthRejected(error)) {
                    userId = IgebaAccount.forceRelogin()
                    runCatching { notifyOrder(songNumber) }
                }
                // 通知失敗唔終局：繼續取址，取址結果先係準。
            }
            val result = try {
                post(
                    "GET_SONGADDR",
                    JSONObject().put("UserId", userId).put("SongNumber", songNumber),
                    address = true,
                )
            } catch (error: IOException) {
                if (attempt == 0 && isAuthRejected(error)) {
                    userId = IgebaAccount.forceRelogin()
                    return@repeat
                }
                throw IOException("取址階段失敗：${error.message}", error)
            }
            val rights = result.optJSONObject("Rights")
                ?: throw IOException("取址階段失敗：i歌霸未返回權限狀態：${result.toString().take(160)}")
            val code = rights.optInt("Code", Int.MIN_VALUE)
            val reason = rights.optString("Reason")
            val url = result.optString("FileUrl")
            if (url.startsWith("http://") || url.startsWith("https://")) {
                if (code != 0 && code != 1) {
                    throw IOException("取址階段失敗：i歌霸未提供播放權限（Code=$code）：$reason")
                }
                return MediaAddress(songNumber, url, result.optInt("VoiceChannel", 0), code, reason)
            }
            // 實測：未登入/過期回 Rights.Code=0、Reason=未登录、FileUrl 空。
            if (attempt == 0) {
                userId = IgebaAccount.forceRelogin()
            } else {
                throw IOException(
                    "取址階段失敗：i歌霸未返回下載地址（Code=$code" +
                        (if (reason.isNotBlank()) "：$reason" else "，請先在設置登入 i歌霸賬號") + "）",
                )
            }
        }
        throw IOException("取址階段失敗：重新登入後仍無下載地址，請在設置重新登入")
    }

    private fun isAuthRejected(error: IOException): Boolean {
        val message = error.message.orEmpty()
        return message.contains("HTTP 401") || message.contains("HTTP 403") ||
            message.contains("未登录") || message.contains("未登入")
    }

    /**
     * 403 expired 恢復第一步（同 hongxang 一致）：通知服務器點歌清單，
     * 之後重新取址先有下載授權。Orders 至少包含當前歌。
     */
    fun notifyOrder(songNumber: String) {
        val userId = IgebaAccount.ensureLoggedIn()
        post(
            "NOTIFY_MYORDER",
            JSONObject()
                .put("UserId", userId)
                .put("Action", 1)
                .put("SongNumbers", songNumber)
                .put("Orders", songNumber),
            address = true,
        )
    }

    fun songs(page: Int, pageSize: Int, filter: JSONObject = JSONObject()): JSONObject {
        // 2026-12-29 實測：空 Filter {} 被伺服器拒（Result=-1「请使用鸿蒙客户端」），
        // Filter 非空先回全量目錄（82,209 首）；PageSize 上限 200，500/1000 回 HTTP 403。
        // 2027-01-01 伺服器改接口：{"Type":0} 只回 {"Result":1} 無 List（曲庫同步
        // 報 No value for List）；非空 Keyword 先回全量（值被忽略，實測 82,209 首）。
        val effectiveFilter = if (filter.length() == 0) JSONObject().put("Keyword", "x") else filter
        val params = JSONObject()
            .put("UserId", 0)
            .put("Filter", effectiveFilter)
            .put("Page", JSONObject().put("PageNo", page).put("PageSize", pageSize.coerceAtMost(200)))
        return post("GET_SONGS", params)
    }

    fun packages(type: Int, page: Int, pageSize: Int): JSONObject =
        post(
            "GET_PACGS",
            JSONObject().put("PackageType", type).put("Filter", "")
                .put("Page", JSONObject().put("PageNo", page).put("PageSize", pageSize.coerceAtMost(200))),
        )
}
