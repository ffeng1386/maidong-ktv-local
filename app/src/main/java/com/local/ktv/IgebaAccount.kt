package com.local.ktv

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.IOException
import java.net.CookieManager
import java.net.CookiePolicy
import java.net.HttpURLConnection
import java.net.URI
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * i歌霸賬號：設置頁登入/登出，密碼加密保存（AndroidKeyStore AES-GCM，API 23+；
 * API 21/22 無 KeyStore 對稱密鑰，退化為混淆保存並在設置頁提示）。
 * 賬號可以係郵箱或手機號（ige8.net 郵箱可註冊）。
 */
object IgebaAccount {
    private const val PREFS = "igeba_account"
    private const val KEY_ALIAS = "igeba_password_key"

    data class Session(val userId: Long, val nickname: String, val account: String)

    @Volatile var session: Session? = null
        private set
    @Volatile private var cookies: CookieManager? = null
    @Volatile private var appContext: Context? = null
    private val loginLock = Any()

    fun initialize(context: Context) {
        appContext = context.applicationContext
    }

    fun savedAccount(): String? =
        appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            ?.getString("account", null)?.takeIf { it.isNotBlank() }

    fun isConfigured(): Boolean = savedAccount() != null && savedPassword() != null

    fun statusText(): String {
        val current = session
        return when {
            current != null -> "已登入：${current.nickname}（${maskAccount(current.account)}）"
            isConfigured() -> "已保存賬號：${maskAccount(savedAccount().orEmpty())}，點歌時自動登入"
            else -> "未登入（郵箱或手機號均可，ige8.net 註冊）"
        }
    }

    private fun maskAccount(account: String): String {
        val at = account.indexOf('@')
        return if (at > 1) account.substring(0, 1) + "***" + account.substring(at)
        else if (account.length > 4) account.substring(0, 2) + "***" + account.takeLast(2)
        else "***"
    }

    /** 登入並保存（後台線程調用）。失敗拋 IOException，訊息可直接顯示。 */
    fun login(account: String, password: String): Session {
        require(account.isNotBlank() && password.isNotEmpty()) { "請輸入賬號和密碼" }
        synchronized(loginLock) {
            val jar = CookieManager(null, CookiePolicy.ACCEPT_ORIGINAL_SERVER)
            val value = authenticate(account.trim(), password, jar)
            session = value
            cookies = jar
            persist(account.trim(), password)
            return value
        }
    }

    fun logout() {
        synchronized(loginLock) {
            session = null
            cookies = null
            appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.clear()?.apply()
        }
    }

    /** 取址前確保已登入：有 session 直接用，否則用已保存賬號自動登入。 */
    fun ensureLoggedIn(): Long = synchronized(loginLock) {
        // 成段同步：唔同步嘅話兩個線程同時見 session 空、同時登入，
        // 後登入覆蓋 session/cookie，先取址嘅地址即失效中途 403。
        session?.let { return@synchronized it.userId }
        val account = savedAccount()
            ?: throw IOException("登入階段失敗：請先在設置登入 i歌霸賬號")
        val password = savedPassword()
            ?: throw IOException("登入階段失敗：請先在設置登入 i歌霸賬號")
        login(account, password).userId
    }

    /** session 可能已過期：清走舊 session，用已保存賬號重新登入。 */
    fun forceRelogin(): Long {
        synchronized(loginLock) {
            session = null
            cookies = null
        }
        return ensureLoggedIn()
    }

    private fun authenticate(account: String, password: String, jar: CookieManager): Session {
        val params = JSONObject()
            .put("UserName", account)
            .put("Password", password)
            .put("ExeInfos", JSONObject().put("MaidongKTV", BuildConfig.VERSION_NAME).toString())
            .put("EnvInfos", JSONObject().put("Os", "Android ${Build.VERSION.RELEASE}").toString())
            .put("PlayerInfos", JSONObject().toString())
            .put("ReferId", 0)
        // 登入要用新 jar 收 cookie，唔可以經 IgebaApiClient.post（佢 attach 舊 session）。
        val form = linkedMapOf("VER" to "10.0", "CMD" to "DO_LOGIN", "PARAMS" to params.toString())
        val body = form.entries.joinToString("&") {
            java.net.URLEncoder.encode(it.key, "UTF-8") + "=" +
                java.net.URLEncoder.encode(it.value, "UTF-8")
        }.toByteArray(Charsets.UTF_8)
        val connection = java.net.URL(IgebaApiClient.ADDRESS_URL).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            // 同 hongxang 一致：唔跟隨重定向、固定長度串流、readTimeout 30s。
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
            connection.setRequestProperty("User-Agent", IgebaApiClient.USER_AGENT)
            connection.setFixedLengthStreamingMode(body.size)
            connection.outputStream.use { it.write(body) }
            if (connection.responseCode !in 200..299) {
                throw IOException("登入階段失敗：HTTP ${connection.responseCode}")
            }
            runCatching {
                jar.put(
                    URI(IgebaApiClient.ADDRESS_URL),
                    connection.headerFields.filterKeys { it != null },
                )
            }
            val result = JSONObject(
                connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() },
            )
            if (result.optInt("Code", -1) <= 0) {
                throw IOException("登入階段失敗：" + result.optString("Reason", "i歌霸登入失敗").take(160) + "（Code=${result.optInt("Code", -1)}）")
            }
            val user = result.optJSONObject("UserInfo")
                ?: throw IOException("登入階段失敗：響應缺少用戶信息")
            val id = user.optLong("UserId", 0)
            if (id <= 0) throw IOException("登入階段失敗：響應缺少有效賬號編號")
            return Session(id, user.optString("NickName", "i歌霸用戶"), account)
        } finally {
            connection.disconnect()
        }
    }

    fun attach(connection: HttpURLConnection) {
        val jar = cookies ?: return
        runCatching {
            jar.get(connection.url.toURI(), emptyMap()).forEach { (key, values) ->
                if (key.equals("Cookie", true)) {
                    connection.setRequestProperty(key, values.joinToString("; "))
                }
            }
        }
    }

    fun receive(connection: HttpURLConnection) {
        val jar = cookies ?: return
        runCatching {
            jar.put(connection.url.toURI(), connection.headerFields.filterKeys { it != null })
        }
    }

    // ===== 密碼加密保存 =====

    private fun persist(account: String, password: String) {
        val prefs = appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE) ?: return
        prefs.edit()
            .putString("account", account)
            .putString("password_enc", encrypt(password))
            .apply()
    }

    private fun savedPassword(): String? {
        val enc = appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            ?.getString("password_enc", null) ?: return null
        return runCatching { decrypt(enc) }.getOrNull()
    }

    private fun secretKey(): SecretKey? {
        if (Build.VERSION.SDK_INT < 23) return null
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        val key = secretKey()
        if (key == null) {
            // API 21/22：無 KeyStore 對稱密鑰，僅混淆（設置頁會提示）。
            val bytes = plain.toByteArray(Charsets.UTF_8)
            for (i in bytes.indices) bytes[i] = (bytes[i].toInt() xor 0x5A).toByte()
            return "x:" + Base64.encodeToString(bytes, Base64.NO_WRAP)
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val cipherText = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return "g:" + Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
            Base64.encodeToString(cipherText, Base64.NO_WRAP)
    }

    private fun decrypt(stored: String): String? {
        return when {
            stored.startsWith("x:") -> {
                val bytes = Base64.decode(stored.substring(2), Base64.NO_WRAP)
                for (i in bytes.indices) bytes[i] = (bytes[i].toInt() xor 0x5A).toByte()
                String(bytes, Charsets.UTF_8)
            }
            stored.startsWith("g:") -> {
                val parts = stored.split(":")
                if (parts.size != 3) return null
                val key = secretKey() ?: return null
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(
                    Cipher.DECRYPT_MODE, key,
                    GCMParameterSpec(128, Base64.decode(parts[1], Base64.NO_WRAP)),
                )
                String(cipher.doFinal(Base64.decode(parts[2], Base64.NO_WRAP)), Charsets.UTF_8)
            }
            else -> null
        }
    }
}
