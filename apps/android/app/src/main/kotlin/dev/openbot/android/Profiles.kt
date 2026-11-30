package dev.openbot.android

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** The OpenBot servers this app knows; each keeps its own WebView profile (its own sign-in). */
class Profiles(context: Context) {
    private val prefs = context.getSharedPreferences("openbot", Context.MODE_PRIVATE)

    data class Profile(val url: String, val name: String) {
        /** The WebView profile name for this server. */
        val key: String get() = "server-" + url.hashCode().toUInt().toString(16)
    }

    val list: List<Profile>
        get() {
            val arr = JSONArray(prefs.getString("profiles", "[]"))
            return (0 until arr.length()).map { arr.getJSONObject(it).let { o -> Profile(o.getString("url"), o.getString("name")) } }
        }

    val current: Profile?
        get() = prefs.getString("current", null)?.let { cur -> list.firstOrNull { it.url == cur } }

    fun add(origin: String): Profile {
        val known = list.firstOrNull { it.url == origin }
        val profile = known ?: Profile(origin, Uri.parse(origin).host ?: origin)
        val all = if (known == null) list + profile else list
        val arr = JSONArray()
        all.forEach { arr.put(JSONObject().put("url", it.url).put("name", it.name)) }
        prefs.edit().putString("profiles", arr.toString()).putString("current", origin).apply()
        return profile
    }

    fun use(url: String) = prefs.edit().putString("current", url).apply()

    fun clearCurrent() = prefs.edit().remove("current").apply()

    /** The session token of a server (for push registration, shortcuts and notification answers). */
    fun token(url: String): String? = prefs.getString("token:$url", null)

    fun setToken(url: String, token: String?) =
        prefs.edit().apply { if (token == null) remove("token:$url") else putString("token:$url", token) }.apply()

    var requireBiometrics: Boolean
        get() = prefs.getBoolean("requireBiometrics", false)
        set(value) = prefs.edit().putBoolean("requireBiometrics", value).apply()

    companion object {
        /** A server address as typed: https unless http is given; only the origin is kept. */
        fun normalize(raw: String): String? {
            val text = raw.trim()
            if (text.isEmpty()) return null
            val uri = Uri.parse(if (text.contains("://")) text else "https://$text")
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme != "https" && scheme != "http") return null
            val host = uri.host?.lowercase() ?: return null
            if (host.isEmpty() || uri.userInfo != null) return null
            val port = if (uri.port > 0) ":${uri.port}" else ""
            return "$scheme://$host$port"
        }
    }
}

/** The few API calls the app makes itself (everything else happens in the web app). Call off the main thread. */
class Api(private val server: String, private val token: String?) {
    class Failure(message: String) : Exception(message)

    private fun call(method: String, path: String, body: JSONObject? = null): String {
        val conn = URL(server + path).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 15_000
        conn.readTimeout = 20_000
        token?.let { conn.setRequestProperty("Cookie", "openbot_session=$it") }
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        val status = conn.responseCode
        val text = (if (status in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        if (status == 401) throw Failure("Open OpenBot and sign in first.")
        if (status !in 200..299) throw Failure(runCatching { JSONObject(text).getString("error") }.getOrDefault("The server answered $status."))
        return text
    }

    fun androidPush(): Boolean = runCatching { JSONObject(call("GET", "/api/config")).getJSONObject("nativePush").getBoolean("android") }.getOrDefault(false)

    fun registerPush(token: String, label: String) {
        call("POST", "/api/push-subscriptions", JSONObject().put("platform", "android").put("token", token).put("label", label))
    }

    fun decide(approvalId: String, allow: Boolean) {
        call("PATCH", "/api/approvals/$approvalId", JSONObject().put("decision", if (allow) "allow" else "deny"))
    }

    companion object {
        fun check(server: String): Boolean = runCatching { JSONObject(Api(server, null).call("GET", "/healthz")).optBoolean("ok") }.getOrDefault(false)
    }
}
