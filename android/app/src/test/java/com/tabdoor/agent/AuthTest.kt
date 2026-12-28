package com.tabdoor.agent

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/** Shared vectors from packages/protocol keep the browser, server and agents in sync. */
class AuthTest {
    private val protocol = File(System.getProperty("tabdoor.protocol") ?: "../../packages/protocol")

    @Test
    fun macMatchesBrowserVector() {
        val expected = File(protocol, "test-vector.txt").readText().trim()
        assertEquals(expected, Auth.mac(ByteArray(32), "client", "sid", "nonce"))
    }

    @Test
    fun macRoundtripAndTamper() {
        val key = ByteArray(32) { 7 }
        val m = Auth.mac(key, "client", "sid-1", "nonce")
        assertTrue(Auth.verify(key, "client", "sid-1", "nonce", m))
        assertFalse(Auth.verify(key, "client", "sid-2", "nonce", m))
        assertFalse(Auth.verify(key, "agent", "sid-1", "nonce", m))
        assertFalse(Auth.verify(ByteArray(32) { 8 }, "client", "sid-1", "nonce", m))
        assertFalse(Auth.verify(key, "client", "sid-1", "nonce", "!!notbase64"))
        assertFalse(Auth.verify(key, "client", "sid-1", "nonce", ""))
    }

    @Test
    fun base64urlMatchesProtocol() {
        assertEquals("-_8", Auth.b64(byteArrayOf(0xfb.toByte(), 0xff.toByte())))
        assertEquals(listOf(0xfb, 0xff), Auth.unb64("-_8=")!!.map { it.toInt() and 0xff })
        assertEquals(22, Auth.randomB64(16).length)
        assertEquals(43, Auth.randomB64(32).length)
    }

    private val vector by lazy { Json.parseToJsonElement(File(protocol, "pass-vector.json").readText()).jsonObject }
    private fun v(k: String) = vector[k]!!.jsonPrimitive.content

    private fun err(block: () -> Unit): String? = try {
        block()
        null
    } catch (e: Auth.PassError) {
        e.message
    }

    @Test
    fun passFromServerVerifies() {
        val now = vector["now"]!!.jsonPrimitive.long
        val p = Auth.verifyPass(v("serverKey"), v("pass"), v("deviceId"), v("sid"), now)
        assertEquals(v("sessionKey"), Auth.b64(p.sessionKey))
        assertEquals(v("user"), p.user)
    }

    @Test
    fun passChecks() {
        val now = vector["now"]!!.jsonPrimitive.long
        val (key, pass, dev, sid) = listOf(v("serverKey"), v("pass"), v("deviceId"), v("sid"))
        assertEquals("pass is for another device or session", err { Auth.verifyPass(key, pass, "other-device", sid, now) })
        assertEquals("pass is for another device or session", err { Auth.verifyPass(key, pass, dev, "other-sid", now) })
        // Expiry is now+120, with 60 s of grace.
        assertEquals(null, err { Auth.verifyPass(key, pass, dev, sid, now + 180) })
        assertEquals("pass expired", err { Auth.verifyPass(key, pass, dev, sid, now + 181) })
        // Another server key.
        assertEquals("bad signature", err { Auth.verifyPass(Auth.b64(ByteArray(32) { 3 }), pass, dev, sid, now) })
        // A changed body breaks the signature.
        val (body, sig) = pass.split('.')
        val forged = String(Auth.unb64(body)!!).replace("user@example.com", "x@example.com")
        assertEquals("bad signature", err { Auth.verifyPass(key, Auth.b64(forged.toByteArray()) + "." + sig, dev, sid, now) })
        assertEquals("malformed pass", err { Auth.verifyPass(key, "nodot", dev, sid, now) })
        assertEquals("bad server key", err { Auth.verifyPass("short", pass, dev, sid, now) })
        try {
            Auth.verifyPass(key, pass.dropLast(4), dev, sid, now)
            fail("truncated signature accepted")
        } catch (_: Auth.PassError) {
        }
    }
}
