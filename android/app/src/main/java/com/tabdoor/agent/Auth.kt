package com.tabdoor.agent

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * End-to-end auth, mirroring packages/protocol (browser) and agent/src/auth.rs.
 *
 *   MAC(label, sid, data) = base64url(HMAC-SHA256(key, "{label}|{sid}|{data}"))
 */
object Auth {
    private val rng = SecureRandom()

    fun b64(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun unb64(s: String): ByteArray? = try {
        Base64.getUrlDecoder().decode(s.trimEnd('='))
    } catch (_: IllegalArgumentException) {
        null
    }

    fun randomB64(n: Int): String = ByteArray(n).also(rng::nextBytes).let(::b64)

    private fun raw(key: ByteArray, label: String, sid: String, data: String): ByteArray {
        val m = Mac.getInstance("HmacSHA256")
        m.init(SecretKeySpec(key, "HmacSHA256"))
        return m.doFinal("$label|$sid|$data".toByteArray(Charsets.UTF_8))
    }

    fun mac(key: ByteArray, label: String, sid: String, data: String): String = b64(raw(key, label, sid, data))

    /** Constant-time check. */
    fun verify(key: ByteArray, label: String, sid: String, data: String, macB64: String): Boolean {
        val sig = unb64(macB64) ?: return false
        return MessageDigest.isEqual(raw(key, label, sid, data), sig)
    }

    /** A connect pass the server signed for a logged-in user (apps/server/src/signaling/passes.ts). */
    data class Pass(val sessionKey: ByteArray, val user: String)

    class PassError(message: String) : Exception(message)

    /** How long past its expiry a pass is still taken (clock differences). */
    private const val PASS_SKEW_S = 60L

    /**
     * Check a pass: signed by [serverKey] (raw Ed25519, base64url), for this
     * device and session, and not expired. Same rules and messages as the Rust agent.
     */
    fun verifyPass(serverKey: String, pass: String, deviceId: String, sid: String, nowUnix: Long): Pass {
        val dot = pass.indexOf('.')
        if (dot < 0) throw PassError("malformed pass")
        val bodyB64 = pass.substring(0, dot)
        val sigB64 = pass.substring(dot + 1)
        val key = unb64(serverKey)?.takeIf { it.size == 32 } ?: throw PassError("bad server key")
        val sig = unb64(sigB64) ?: throw PassError("malformed pass")
        val signer = Ed25519Signer()
        signer.init(false, Ed25519PublicKeyParameters(key, 0))
        val signed = "rdesk-pass-v1.$bodyB64".toByteArray(Charsets.UTF_8)
        signer.update(signed, 0, signed.size)
        if (sig.size != 64 || !signer.verifySignature(sig)) throw PassError("bad signature")
        val body = try {
            Json.parseToJsonElement(String(unb64(bodyB64) ?: throw PassError("malformed pass"), Charsets.UTF_8)).jsonObject
        } catch (e: PassError) {
            throw e
        } catch (_: Exception) {
            throw PassError("malformed pass")
        }
        try {
            if (body["v"]!!.jsonPrimitive.int != 1) throw PassError("unknown pass version")
            if (body["d"]!!.jsonPrimitive.content != deviceId || body["s"]!!.jsonPrimitive.content != sid) {
                throw PassError("pass is for another device or session")
            }
            if (body["e"]!!.jsonPrimitive.long + PASS_SKEW_S < nowUnix) throw PassError("pass expired")
            val sessionKey = unb64(body["k"]!!.jsonPrimitive.content)?.takeIf { it.size == 32 } ?: throw PassError("malformed pass")
            return Pass(sessionKey, body["u"]?.jsonPrimitive?.content ?: "")
        } catch (e: PassError) {
            throw e
        } catch (_: Exception) {
            throw PassError("malformed pass")
        }
    }
}
