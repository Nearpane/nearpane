package com.rdesk.agent

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.Json

/** A WebRTC peer for one browser session (see [WebRtcPeer]). */
interface Peer {
    /** Connected peer to peer: it no longer needs the signaling server. */
    val connected: Boolean
    fun setAnswer(sdp: String)
    fun addIce(mline: Int, candidate: String)
    fun close()
}

/** What [AgentCore] needs from the app; everything Android-specific is behind it. */
interface AgentIo {
    /** Send a message to the signaling server. */
    fun send(msg: JsonObject)

    /** Start streaming to an authenticated browser; the offer is MACed with [key]. Throws on failure. */
    fun startPeer(sid: String, iceServers: JsonArray, key: ByteArray): Peer

    /** hostname, os, desktop, version, screen…: what the dashboard shows. */
    fun statusInfo(): JsonObject

    fun saveConfig(cfg: Config)

    fun applySettings(settings: JsonObject)

    /** Dashboard actions this device can run. */
    val actions: List<String>

    /** Run one; null when it worked, else why not. Answers may come later via [AgentCore.actionDone]. */
    fun runAction(action: String, text: String, from: String, done: (String?) -> Unit)

    /** A browser started or stopped viewing; [who] is the pass's user, or "link". */
    fun viewing(active: Boolean, who: String)

    fun nowMs(): Long

    fun log(msg: String)
}

/**
 * The agent's side of the signaling protocol, as in agent/src/main.rs
 * (`Agent::handle`): sessions, the challenge/MAC handshake, server passes,
 * enrollment. Not thread-safe: call it from one thread.
 */
class AgentCore(cfg: Config, private val io: AgentIo) {
    var cfg: Config = cfg
        private set

    private sealed interface State {
        data object Joined : State
        data class Challenged(val nonce: String) : State
        data class Active(val peer: Peer) : State
    }

    private class Session(val ice: JsonArray, var state: State, var key: ByteArray, var who: String = "link")

    private val sessions = HashMap<String, Session>()
    private val failures = ArrayDeque<Long>()
    private var lockedUntil = 0L

    val viewing: Boolean get() = sessions.values.any { it.state is State.Active }

    /** The messages that open every signaling connection. */
    fun greeting(): List<JsonObject> = buildList {
        add(buildJsonObject { put("type", "register"); put("secret", cfg.registerSecret) })
        add(status())
        cfg.enrollToken?.let { t -> add(buildJsonObject { put("type", "enroll"); put("token", t) }) }
        // A session that carried on peer to peer while we were away.
        if (viewing) add(buildJsonObject { put("type", "status"); put("active", true) })
    }

    fun status(): JsonObject = buildJsonObject {
        put("type", "status")
        put("info", JsonObject(io.statusInfo() + mapOf("access" to JsonPrimitive(cfg.access), "actions" to JsonArray(io.actions.map { JsonPrimitive(it) }))))
    }

    fun reportStatus() = io.send(status())

    /** Local changes from the app's screen (link-only switch, new key). */
    fun updateConfig(c: Config) {
        cfg = c
        reportStatus()
    }

    private fun bye(sid: String, reason: String) {
        io.send(buildJsonObject { put("type", "bye"); put("sid", sid); put("reason", reason) })
        drop(sid)
    }

    private fun drop(sid: String) {
        val s = sessions.remove(sid) ?: return
        val st = s.state
        if (st is State.Active) {
            st.peer.close()
            io.log("[$sid] session ended")
            io.send(buildJsonObject { put("type", "status"); put("active", false) })
            io.viewing(false, s.who)
        }
    }

    /** End a session from our side (connection lost, capture stopped). */
    fun endSession(sid: String, reason: String) {
        if (sessions.containsKey(sid)) bye(sid, reason)
    }

    /** Stop sharing: every session. */
    fun endAll() {
        for (sid in sessions.keys.toList()) drop(sid)
    }

    /**
     * The signaling connection is gone: end the sessions that still needed it
     * (being set up); connected ones carry on peer to peer.
     */
    fun endUnconnected() {
        for ((sid, s) in sessions.toList()) {
            if ((s.state as? State.Active)?.peer?.connected != true) drop(sid)
        }
        if (sessions.isNotEmpty()) io.log("lost the server; ${sessions.size} connected session(s) carry on peer to peer")
    }

    /** End whoever is viewing (from the phone's notification). */
    fun endViewing(reason: String) {
        for ((sid, s) in sessions.toList()) {
            if (s.state is State.Active) {
                io.log("[$sid] $reason")
                bye(sid, reason)
            }
        }
    }

    /** Who is viewing now, if anyone. */
    val viewer: String? get() = sessions.values.firstOrNull { it.state is State.Active }?.who

    private fun locked() = io.nowMs() < lockedUntil

    private fun fail() {
        val now = io.nowMs()
        failures.addLast(now)
        while (failures.isNotEmpty() && now - failures.first() > 600_000) failures.removeFirst()
        if (failures.size >= 5) {
            io.log("too many failed connection attempts; refusing new ones for 5 minutes")
            lockedUntil = now + 300_000
            failures.clear()
        }
    }

    fun handle(text: String) {
        val v = try {
            Json.parseToJsonElement(text).jsonObject
        } catch (_: Exception) {
            return
        }
        fun s(k: String) = (v[k] as? JsonPrimitive)?.contentOrNull ?: ""
        val sid = s("sid")
        when (s("type")) {
            "registered" -> io.log(
                when {
                    cfg.serverKey != null && !cfg.linkOnly -> "registered; in account workspace \"${cfg.workspace}\"; waiting for browsers"
                    cfg.serverKey != null -> "registered; link only; waiting for browsers"
                    else -> "registered with signaling server; waiting for browsers"
                },
            )
            "enrolled" -> {
                val key = s("serverKey")
                val ws = s("workspace")
                if (Auth.unb64(key)?.size != 32) return io.log("enrollment: the server sent a malformed key")
                io.log("joined account workspace \"$ws\"")
                cfg = cfg.copy(serverKey = key, workspace = ws, enrollToken = null)
                io.saveConfig(cfg)
                reportStatus()
            }
            "unenrolled" -> if (cfg.serverKey != null) {
                io.log("removed from its account; only the connect link works now")
                cfg = cfg.copy(serverKey = null, workspace = null)
                io.saveConfig(cfg)
                reportStatus()
            }
            "settings" -> io.applySettings(v["settings"] as? JsonObject ?: JsonObject(emptyMap()))
            "action" -> action(s("id"), s("action"), s("text"), s("from"))
            "error" -> when (s("code")) {
                "enroll" -> {
                    io.log("enrollment failed: ${s("message")}")
                    cfg = cfg.copy(enrollToken = null)
                    io.saveConfig(cfg)
                }
                "taken" -> io.log("the server says another agent owns this device id; reset this app's identity")
                else -> io.log("server error: ${s("message")}")
            }
            "client-joined" -> sessions[sid] = Session(v["iceServers"] as? JsonArray ?: JsonArray(emptyList()), State.Joined, cfg.keyBytes)
            // The browser's link to the server closed. A connected session
            // doesn't need it (the browser says goodbye on the data channel,
            // and a closed tab breaks the connection); one being set up does.
            "client-left" -> {
                val st = sessions[sid]?.state
                if (st is State.Active && st.peer.connected) io.log("[$sid] the browser lost the server; the session carries on peer to peer")
                else drop(sid)
            }
            // Ended by the server: the dashboard disconnected it, a share link was revoked.
            "bye" -> drop(sid)
            "hello" -> {
                val cnonce = s("cnonce")
                val pass = s("pass")
                val sess = sessions[sid] ?: return
                if (sess.state != State.Joined || cnonce.isEmpty() || cnonce.length > 128) return
                if (pass.isNotEmpty()) {
                    val serverKey = cfg.serverKey?.takeIf { !cfg.linkOnly } ?: return bye(sid, "this desktop accepts only its connect link")
                    try {
                        val p = Auth.verifyPass(serverKey, pass, cfg.deviceId, sid, io.nowMs() / 1000)
                        io.log("[$sid] connect pass for ${p.user}")
                        sess.key = p.sessionKey
                        sess.who = p.user.ifEmpty { "account" }
                    } catch (e: Auth.PassError) {
                        io.log("[$sid] rejected connect pass: ${e.message}")
                        return bye(sid, "connect pass rejected")
                    }
                }
                val nonce = Auth.randomB64(16)
                val proof = Auth.mac(sess.key, "agent", sid, cnonce)
                sess.state = State.Challenged(nonce)
                io.send(buildJsonObject { put("type", "challenge"); put("sid", sid); put("nonce", nonce); put("proof", proof) })
            }
            "auth" -> {
                val sess = sessions[sid] ?: return
                val st = sess.state as? State.Challenged ?: return
                if (locked()) return bye(sid, "too many failed attempts; try again later")
                if (!Auth.verify(sess.key, "client", sid, st.nonce, s("mac"))) {
                    io.log("[$sid] authentication failed")
                    fail()
                    return bye(sid, "authentication failed")
                }
                // One viewer at a time: the newest authenticated browser wins.
                for ((other, o) in sessions.toList()) {
                    if (other != sid && o.state is State.Active) bye(other, "another browser connected")
                }
                try {
                    val peer = io.startPeer(sid, sess.ice, sess.key)
                    sess.state = State.Active(peer)
                    io.log("[$sid] authenticated; streaming")
                    io.send(buildJsonObject { put("type", "status"); put("active", true) })
                    io.viewing(true, sess.who)
                } catch (e: Exception) {
                    io.log("[$sid] could not start stream: $e")
                    bye(sid, "agent could not start the stream")
                }
            }
            "answer" -> {
                val sess = sessions[sid] ?: return
                val sdp = s("sdp")
                if (!Auth.verify(sess.key, "answer", sid, sdp, s("mac"))) return bye(sid, "answer failed integrity check")
                val st = sess.state as? State.Active ?: return
                try {
                    st.peer.setAnswer(sdp)
                } catch (e: Exception) {
                    io.log("[$sid] $e")
                    bye(sid, "bad answer")
                }
            }
            "ice" -> {
                val st = sessions[sid]?.state as? State.Active ?: return
                st.peer.addIce((v["sdpMLineIndex"] as? JsonPrimitive)?.intOrNull ?: 0, s("candidate"))
            }
        }
    }

    private fun action(id: String, action: String, text: String, from: String) {
        io.log("dashboard action \"$action\" from $from")
        val reply = { error: String? ->
            io.send(buildJsonObject {
                put("type", "action-result"); put("id", id); put("ok", error == null); put("error", error)
            })
        }
        if (action !in io.actions) return reply("this agent can't do \"$action\"")
        io.runAction(action, text, from, reply)
    }

    /** For tests and logs. */
    fun sessionIds(): Set<String> = sessions.keys.toSet()
}
