package com.guru.instasaver

import android.content.Context
import android.webkit.CookieManager

/**
 * Stores an OPTIONAL Instagram session cookie strictly on-device.
 * Public Reels, Videos, Photos, Carousels, and Share links DO NOT require signing in.
 * A session cookie is only used when downloading Instagram Stories/Highlights.
 */
class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getCookie(): String? {
        val raw = prefs.getString(KEY_COOKIE, null)?.trim()
        if (raw.isNullOrEmpty()) return null
        return normalizeCookie(raw)
    }

    fun hasSession(): Boolean {
        val c = getCookie() ?: return false
        return c.contains("sessionid=")
    }

    fun saveCookie(raw: String) {
        val normalized = normalizeCookie(raw)
        if (normalized != null) {
            prefs.edit().putString(KEY_COOKIE, normalized).apply()
        }
    }

    fun clearSession() {
        prefs.edit().remove(KEY_COOKIE).apply()
        try {
            val cm = CookieManager.getInstance()
            cm.removeAllCookies(null)
            cm.flush()
        } catch (_: Throwable) {
            // Ignore WebView cleanup errors
        }
    }

    companion object {
        private const val PREFS_NAME = "guru_insta_saver_prefs"
        private const val KEY_COOKIE = "optional_ig_cookie"

        fun normalizeCookie(rawInput: String): String? {
            var raw = rawInput.trim()
            if ((raw.startsWith("\"") && raw.endsWith("\"")) ||
                (raw.startsWith("'") && raw.endsWith("'"))
            ) {
                raw = raw.substring(1, raw.length - 1).trim()
            }
            raw = raw.replace(Regex("^cookie:\\s*", RegexOption.IGNORE_CASE), "").trim()
            if (raw.isEmpty()) return null

            var cookie = if (raw.contains("=")) raw else "sessionid=$raw"
            if (!Regex("(?:^|;\\s*)ds_user_id=", RegexOption.IGNORE_CASE).containsMatchIn(cookie)) {
                val sid = extractValue(cookie, "sessionid")
                if (!sid.isNullOrEmpty()) {
                    val decoded = try {
                        java.net.URLDecoder.decode(sid, "UTF-8")
                    } catch (_: Exception) {
                        sid
                    }
                    val prefix = decoded.split(":").firstOrNull().orEmpty()
                    if (Regex("^\\d{3,24}$").matches(prefix)) {
                        cookie = "$cookie; ds_user_id=$prefix"
                    }
                }
            }
            return cookie
        }

        fun extractValue(cookie: String?, name: String): String? {
            if (cookie.isNullOrEmpty()) return null
            val escaped = Regex.escape(name)
            val match = Regex("(?:^|;\\s*)$escaped=([^;]+)", RegexOption.IGNORE_CASE)
                .find(cookie)
            return match?.groupValues?.getOrNull(1)?.trim()
        }
    }
}
