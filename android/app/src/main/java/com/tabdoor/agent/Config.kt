package com.tabdoor.agent

import android.content.Context

/**
 * This device's identity and settings, like the Rust agent's config
 * (agent/src/config.rs). Kept in the app's private storage.
 */
data class Config(
    /** Public routing id (safe to share; useless without the key). */
    val deviceId: String,
    /** 32-byte secret, base64url. Never sent to the signaling server. */
    val key: String,
    /** Proves to the server that this agent owns [deviceId] (it keeps only a hash). */
    val registerSecret: String,
    /** Agent websocket base, e.g. wss://tabdoor.example.com */
    val signalUrl: String,
    /** Web client base, e.g. https://tabdoor.example.com */
    val webUrl: String,
    /** Set once enrolled: the server's Ed25519 public key and workspace name. */
    val serverKey: String? = null,
    val workspace: String? = null,
    /** Accept only the link's key, never server passes. */
    val linkOnly: Boolean = false,
    /** One-time dashboard token, used on the next connection and then dropped. */
    val enrollToken: String? = null,
) {
    val keyBytes: ByteArray get() = Auth.unb64(key)?.takeIf { it.size == 32 } ?: error("key must be 32 bytes")

    /** "account" if server passes are accepted, else "link". */
    val access: String get() = if (serverKey != null && !linkOnly) "account" else "link"

    val connectLink: String get() = "${webUrl.trimEnd('/')}/c/$deviceId#k=$key"

    val agentWsUrl: String get() = "${signalUrl.trimEnd('/')}/ws/agent?id=$deviceId"

    companion object {
        fun new(signalUrl: String, webUrl: String) = Config(
            deviceId = Auth.randomB64(16),
            key = Auth.randomB64(32),
            registerSecret = Auth.randomB64(32),
            signalUrl = signalUrl,
            webUrl = webUrl,
        )

        /**
         * What the user typed ("tabdoor.example.com", "https://…", "wss://…")
         * as (signal URL, web URL). Null if it isn't a usable address.
         */
        fun serverUrls(input: String): Pair<String, String>? {
            var s = input.trim().trimEnd('/')
            if (s.isEmpty() || s.any { it.isWhitespace() }) return null
            if (!s.contains("://")) s = "https://$s"
            val scheme = s.substringBefore("://").lowercase()
            val rest = s.substringAfter("://")
            if (rest.isEmpty() || rest.startsWith("/")) return null
            return when (scheme) {
                "https", "wss" -> "wss://$rest" to "https://$rest"
                "http", "ws" -> "ws://$rest" to "http://$rest"
                else -> null
            }
        }

        /** Dashboard tokens look like `rdt_` + base64url characters. */
        fun checkToken(t: String): String? {
            val s = t.trim()
            if (!s.startsWith("rdt_") || s.length > 100 || s.length < 5) return null
            return s.takeIf { it.substring(4).all { c -> c.isLetterOrDigit() && c.code < 128 || c == '-' || c == '_' } }
        }
    }
}

/** Persists [Config] in private SharedPreferences. */
class ConfigStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("tabdoor-agent", Context.MODE_PRIVATE)

    @Synchronized
    fun load(): Config? {
        val id = prefs.getString("deviceId", null) ?: return null
        return Config(
            deviceId = id,
            key = prefs.getString("key", null) ?: return null,
            registerSecret = prefs.getString("registerSecret", null) ?: return null,
            signalUrl = prefs.getString("signalUrl", null) ?: return null,
            webUrl = prefs.getString("webUrl", null) ?: return null,
            serverKey = prefs.getString("serverKey", null),
            workspace = prefs.getString("workspace", null),
            linkOnly = prefs.getBoolean("linkOnly", false),
            enrollToken = prefs.getString("enrollToken", null),
        )
    }

    @Synchronized
    fun save(c: Config) {
        prefs.edit()
            .putString("deviceId", c.deviceId)
            .putString("key", c.key)
            .putString("registerSecret", c.registerSecret)
            .putString("signalUrl", c.signalUrl)
            .putString("webUrl", c.webUrl)
            .putString("serverKey", c.serverKey)
            .putString("workspace", c.workspace)
            .putBoolean("linkOnly", c.linkOnly)
            .putString("enrollToken", c.enrollToken)
            .commit()
    }

    /** Dashboard settings (fps, bitrate…), as the JSON the server sent. */
    var settingsJson: String?
        get() = prefs.getString("settings", null)
        set(v) {
            prefs.edit().putString("settings", v).apply()
        }
}
