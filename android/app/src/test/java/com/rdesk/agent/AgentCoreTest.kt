package com.rdesk.agent

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The signaling side of the agent, driven the way the browser and server drive the Rust agent. */
class AgentCoreTest {
    private class FakePeer : Peer {
        override var connected = false
        var gotAnswer: String? = null
        val ice = ArrayList<Pair<Int, String>>()
        var closed = false
        override fun setAnswer(sdp: String) {
            gotAnswer = sdp
        }

        override fun addIce(mline: Int, candidate: String) {
            ice.add(mline to candidate)
        }

        override fun close() {
            closed = true
        }
    }

    private class FakeIo : AgentIo {
        val sent = ArrayList<JsonObject>()
        val peers = HashMap<String, FakePeer>()
        val peerKeys = HashMap<String, ByteArray>()
        var saved: Config? = null
        var now = 1_800_000_000_000L
        override fun send(msg: JsonObject) {
            sent.add(msg)
        }

        override fun startPeer(sid: String, iceServers: JsonArray, key: ByteArray): Peer {
            peerKeys[sid] = key
            return FakePeer().also { peers[sid] = it }
        }

        override fun statusInfo() = buildJsonObject { put("hostname", "phone"); put("os", "android") }
        override fun saveConfig(cfg: Config) {
            saved = cfg
        }

        override fun applySettings(settings: JsonObject) {}
        override val actions = listOf("message")
        override fun runAction(action: String, text: String, from: String, done: (String?) -> Unit) = done(null)
        val viewers = ArrayList<Pair<Boolean, String>>()
        override fun viewing(active: Boolean, who: String) {
            viewers.add(active to who)
        }
        override fun nowMs() = now
        override fun log(msg: String) {}

        fun last(type: String) = sent.last { it["type"]!!.jsonPrimitive.content == type }
    }

    private fun msg(vararg kv: Pair<String, Any>) = JsonObject(kv.associate { (k, v) -> k to if (v is Number) JsonPrimitive(v) else JsonPrimitive(v.toString()) }).toString()

    private val cfg = Config.new("wss://rdesk.example.com", "https://rdesk.example.com")

    /** The browser's side of the handshake (session.ts), with [key]. */
    private fun handshake(core: AgentCore, io: FakeIo, sid: String, key: ByteArray, pass: String? = null): Boolean {
        core.handle(buildJsonObject { put("type", "client-joined"); put("sid", sid); put("iceServers", Json.parseToJsonElement("""[{"urls":"stun:stun.example.com"}]""")) }.toString())
        val cnonce = Auth.randomB64(16)
        core.handle(buildJsonObject { put("type", "hello"); put("sid", sid); put("cnonce", cnonce); if (pass != null) put("pass", pass) }.toString())
        val ch = io.sent.lastOrNull() ?: return false
        if (ch["type"]!!.jsonPrimitive.content != "challenge") return false
        // The browser checks the agent's proof before answering.
        assertTrue(Auth.verify(key, "agent", sid, cnonce, ch["proof"]!!.jsonPrimitive.content))
        val nonce = ch["nonce"]!!.jsonPrimitive.content
        core.handle(msg("type" to "auth", "sid" to sid, "mac" to Auth.mac(key, "client", sid, nonce)))
        return io.peers.containsKey(sid)
    }

    @Test
    fun greetingRegistersFirst() {
        val io = FakeIo()
        val core = AgentCore(cfg.copy(enrollToken = "rdt_abc"), io)
        val g = core.greeting()
        assertEquals(listOf("register", "status", "enroll"), g.map { it["type"]!!.jsonPrimitive.content })
        assertEquals(cfg.registerSecret, g[0]["secret"]!!.jsonPrimitive.content)
        val info = g[1]["info"]!!.jsonObject
        assertEquals("android", info["os"]!!.jsonPrimitive.content)
        assertEquals("link", info["access"]!!.jsonPrimitive.content)
        assertEquals(listOf("message"), info["actions"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("rdt_abc", g[2]["token"]!!.jsonPrimitive.content)
    }

    @Test
    fun linkKeyHandshakeAndAnswer() {
        val io = FakeIo()
        val core = AgentCore(cfg, io)
        assertTrue(handshake(core, io, "s1", cfg.keyBytes))
        assertTrue(io.peerKeys["s1"]!!.contentEquals(cfg.keyBytes))
        assertEquals(true, io.last("status")["active"]!!.jsonPrimitive.content.toBoolean())
        // A tampered answer is refused; a MACed one goes to the peer.
        core.handle(msg("type" to "answer", "sid" to "s1", "sdp" to "v=0", "mac" to Auth.mac(cfg.keyBytes, "answer", "s1", "v=1")))
        assertEquals("answer failed integrity check", io.last("bye")["reason"]!!.jsonPrimitive.content)
        assertTrue(handshake(core, io, "s2", cfg.keyBytes))
        core.handle(msg("type" to "ice", "sid" to "s2", "candidate" to "candidate:1 1 udp 1 1.2.3.4 5 typ host", "sdpMLineIndex" to 0))
        core.handle(msg("type" to "answer", "sid" to "s2", "sdp" to "v=0", "mac" to Auth.mac(cfg.keyBytes, "answer", "s2", "v=0")))
        assertEquals("v=0", io.peers["s2"]!!.gotAnswer)
        assertEquals(1, io.peers["s2"]!!.ice.size)
        // One viewer at a time.
        assertTrue(handshake(core, io, "s3", cfg.keyBytes))
        assertTrue(io.peers["s2"]!!.closed)
        assertEquals(setOf("s3"), core.sessionIds())
    }

    @Test
    fun wrongKeyFailsAndLocksOut() {
        val io = FakeIo()
        val core = AgentCore(cfg, io)
        val wrong = ByteArray(32) { 1 }
        core.handle(msg("type" to "client-joined", "sid" to "x"))
        core.handle(msg("type" to "hello", "sid" to "x", "cnonce" to "abc"))
        val nonce = io.last("challenge")["nonce"]!!.jsonPrimitive.content
        core.handle(msg("type" to "auth", "sid" to "x", "mac" to Auth.mac(wrong, "client", "x", nonce)))
        assertEquals("authentication failed", io.last("bye")["reason"]!!.jsonPrimitive.content)
        for (i in 1..4) {
            core.handle(msg("type" to "client-joined", "sid" to "x$i"))
            core.handle(msg("type" to "hello", "sid" to "x$i", "cnonce" to "abc"))
            core.handle(msg("type" to "auth", "sid" to "x$i", "mac" to "AAAA"))
        }
        // Five failures: even the right key is refused for a while.
        core.handle(msg("type" to "client-joined", "sid" to "ok"))
        core.handle(msg("type" to "hello", "sid" to "ok", "cnonce" to "abc"))
        val n = io.last("challenge")["nonce"]!!.jsonPrimitive.content
        core.handle(msg("type" to "auth", "sid" to "ok", "mac" to Auth.mac(cfg.keyBytes, "client", "ok", n)))
        assertEquals("too many failed attempts; try again later", io.last("bye")["reason"]!!.jsonPrimitive.content)
        io.now += 301_000
        assertTrue(handshake(core, io, "later", cfg.keyBytes))
    }

    @Test
    fun serverPassesOnlyInAccountMode() {
        val vector = Json.parseToJsonElement(File(System.getProperty("rdesk.protocol") ?: "../../packages/protocol", "pass-vector.json").readText()).jsonObject
        fun v(k: String) = vector[k]!!.jsonPrimitive.content
        val sessionKey = Auth.unb64(v("sessionKey"))!!
        val base = cfg.copy(deviceId = v("deviceId"))

        // Not in an account: passes are refused.
        var io = FakeIo().apply { now = vector["now"]!!.jsonPrimitive.long * 1000 }
        assertTrue(!handshake(AgentCore(base, io), io, v("sid"), sessionKey, v("pass")))
        assertEquals("this desktop accepts only its connect link", io.last("bye")["reason"]!!.jsonPrimitive.content)

        // In an account: the pass's session key keys the handshake.
        io = FakeIo().apply { now = vector["now"]!!.jsonPrimitive.long * 1000 }
        val inAccount = base.copy(serverKey = v("serverKey"), workspace = "w")
        assertTrue(handshake(AgentCore(inAccount, io), io, v("sid"), sessionKey, v("pass")))
        assertTrue(io.peerKeys[v("sid")]!!.contentEquals(sessionKey))
        assertEquals(listOf(true to v("user")), io.viewers)

        // Link only: refused again.
        io = FakeIo().apply { now = vector["now"]!!.jsonPrimitive.long * 1000 }
        assertTrue(!handshake(AgentCore(inAccount.copy(linkOnly = true), io), io, v("sid"), sessionKey, v("pass")))

        // Expired.
        io = FakeIo().apply { now = (vector["now"]!!.jsonPrimitive.long + 3600) * 1000 }
        assertTrue(!handshake(AgentCore(inAccount, io), io, v("sid"), sessionKey, v("pass")))
        assertEquals("connect pass rejected", io.last("bye")["reason"]!!.jsonPrimitive.content)
    }

    @Test
    fun connectedSessionsOutliveTheServer() {
        val io = FakeIo()
        val core = AgentCore(cfg, io)
        assertTrue(handshake(core, io, "up", cfg.keyBytes))
        io.peers["up"]!!.connected = true
        core.handle(msg("type" to "client-joined", "sid" to "setting-up"))
        // The browser lost the server: a connected session doesn't care.
        core.handle(msg("type" to "client-left", "sid" to "up"))
        assertEquals(setOf("up", "setting-up"), core.sessionIds())
        // We lost the server: only sessions still being set up end.
        core.endUnconnected()
        assertEquals(setOf("up"), core.sessionIds())
        assertTrue(!io.peers["up"]!!.closed)
        // Back online: the server hears we're still streaming.
        assertEquals(listOf("register", "status", "status"), core.greeting().map { it["type"]!!.jsonPrimitive.content })
        // Not connected (yet): client-left ends it.
        io.peers["up"]!!.connected = false
        core.handle(msg("type" to "client-left", "sid" to "up"))
        assertTrue(io.peers["up"]!!.closed)
    }

    @Test
    fun personAtThePhoneDisconnects() {
        val io = FakeIo()
        val core = AgentCore(cfg, io)
        assertTrue(handshake(core, io, "v", cfg.keyBytes))
        assertEquals("link", core.viewer)
        core.endViewing("disconnected by the person at the phone")
        assertEquals("disconnected by the person at the phone", io.last("bye")["reason"]!!.jsonPrimitive.content)
        assertEquals(listOf(true to "link", false to "link"), io.viewers)
        assertNull(core.viewer)
    }

    @Test
    fun enrollment() {
        val io = FakeIo()
        val core = AgentCore(cfg.copy(enrollToken = "rdt_abc"), io)
        core.handle(msg("type" to "enrolled", "serverKey" to "short", "workspace" to "w"))
        assertNull(io.saved)
        val key = Auth.b64(ByteArray(32) { 5 })
        core.handle(msg("type" to "enrolled", "serverKey" to key, "workspace" to "Team"))
        assertEquals(key, io.saved!!.serverKey)
        assertNull(io.saved!!.enrollToken)
        assertEquals("account", io.last("status")["info"]!!.jsonObject["access"]!!.jsonPrimitive.content)
        core.handle(msg("type" to "unenrolled"))
        assertNull(io.saved!!.serverKey)
        assertEquals("link", core.cfg.access)
    }

    @Test
    fun actionsAnswerWithTheirId() {
        val io = FakeIo()
        val core = AgentCore(cfg, io)
        core.handle(msg("type" to "action", "id" to "a1", "action" to "message", "text" to "hi", "from" to "me"))
        assertEquals("true", io.last("action-result")["ok"]!!.jsonPrimitive.content)
        core.handle(msg("type" to "action", "id" to "a2", "action" to "reboot"))
        val r = io.last("action-result")
        assertEquals("a2", r["id"]!!.jsonPrimitive.content)
        assertEquals("false", r["ok"]!!.jsonPrimitive.content)
    }

    @Test
    fun configLinksAndUrls() {
        val c = Config("dev12345", "k".repeat(43), "s".repeat(43), "wss://rdesk.example.com/", "https://rdesk.example.com/")
        assertEquals("https://rdesk.example.com/c/dev12345#k=${"k".repeat(43)}", c.connectLink)
        assertEquals("wss://rdesk.example.com/ws/agent?id=dev12345", c.agentWsUrl)
        assertEquals("wss://rdesk.example.com" to "https://rdesk.example.com", Config.serverUrls("rdesk.example.com"))
        assertEquals("ws://10.0.2.2:8080" to "http://10.0.2.2:8080", Config.serverUrls("http://10.0.2.2:8080/"))
        assertEquals("wss://rdesk.example.com" to "https://rdesk.example.com", Config.serverUrls("wss://rdesk.example.com"))
        assertNull(Config.serverUrls("ftp://x"))
        assertNull(Config.serverUrls(""))
        assertEquals("rdt_ab-_9", Config.checkToken(" rdt_ab-_9 "))
        assertNull(Config.checkToken("abc"))
        assertNull(Config.checkToken("rdt_a b"))
        assertTrue(Regex("^[A-Za-z0-9_-]{8,64}$").matches(Config.new("wss://x", "https://x").deviceId))
    }
}
