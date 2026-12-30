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
                throw IOException("i歌霸接口 HTTP ${connection.responseCode}")
            }
            IgebaAccount.receive(connection)
            val result = JSONObject(
                connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() },
            )
            if (result.has("Result") && result.optInt("Result") < 0) {
                throw IOException(result.optString("Description", "i歌霸拒絕請求"))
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

    /** 取下載地址；未登入時拋錯提示去設置登入。 */
    fun address(songNumber: String): MediaAddress {
        require(songNumber.matches(Regex("\\d{1,16}"))) { "缺少有效的 i歌霸歌曲編號" }
        val userId = IgebaAccount.ensureLoggedIn()
        val result = post(
            "GET_SONGADDR",
            JSONObject().put("UserId", userId).put("SongNumber", songNumber),
            address = true,
        )
        val rights = result.optJSONObject("Rights") ?: throw IOException("i歌霸未返回權限狀態")
        val code = rights.optInt("Code", Int.MIN_VALUE)
        if (code != 0 && code != 1) {
            throw IOException(rights.optString("Reason", "i歌霸未提供播放權限"))
        }
        val url = result.optString("FileUrl")
        require(url.startsWith("http://") || url.startsWith("https://")) {
            "i歌霸未返回下載地址（請先在設置登入 i歌霸賬號）"
        }
        return MediaAddress(songNumber, url, result.optInt("VoiceChannel", 0), code, rights.optString("Reason"))
    }

    fun songs(page: Int, pageSize: Int, filter: JSONObject = JSONObject()): JSONObject {
        val params = JSONObject()
            .put("UserId", 0)
            .put("Filter", filter)
            .put("Page", JSONObject().put("PageNo", page).put("PageSize", pageSize))
        if (filter.length() == 0 && pageSize == 1000) {
            params.put("Order", org.json.JSONArray().put(JSONObject().put("SongName", 0)))
        }
        return post("GET_SONGS", params)
    }

    fun packages(type: Int, page: Int, pageSize: Int): JSONObject =
        post(
            "GET_PACGS",
            JSONObject().put("PackageType", type).put("Filter", "")
                .put("Page", JSONObject().put("PageNo", page).put("PageSize", pageSize)),
        )
}
