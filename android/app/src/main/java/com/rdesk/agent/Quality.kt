package com.rdesk.agent

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlin.math.roundToLong

/**
 * What the viewer prefers when there isn't bandwidth for everything
 * (`{"t":"view","picture":"sharp"|"balanced"|"smooth","fps":n|null}`), as
 * agent/src/media.rs `ViewPref`. Resolution always stays: input coordinates
 * are in video pixels.
 */
data class ViewPref(val picture: String = "balanced", val fps: Int? = null) {
    /** Frame rate and bitrate cap for this preference, from the dashboard's. */
    fun apply(opts: StreamOpts): StreamOpts {
        var fps = if (picture == "sharp") minOf(opts.fps, SHARP_FPS) else opts.fps
        val kbps = if (picture == "smooth") opts.bitrateKbps * SMOOTH_KBPS_PCT / 100 else opts.bitrateKbps
        fps = this.fps?.coerceIn(MIN_FPS, MAX_FPS) ?: fps
        return StreamOpts(fps = fps, bitrateKbps = maxOf(kbps, MIN_KBPS))
    }

    companion object {
        const val SHARP_FPS = 15
        const val SMOOTH_KBPS_PCT = 60
        const val MIN_FPS = 5

        /** A frame rate the viewer picks may go above the dashboard's, up to this. */
        const val MAX_FPS = 60
        const val MIN_KBPS = 300

        fun parse(v: JsonObject): ViewPref {
            val picture = when ((v["picture"] as? JsonPrimitive)?.contentOrNull) {
                "sharp" -> "sharp"
                "smooth" -> "smooth"
                else -> "balanced"
            }
            val fps = (v["fps"] as? JsonPrimitive)?.intOrNull?.coerceAtMost(240)
            return ViewPref(picture, fps)
        }
    }
}

/**
 * Loss over each interval from cumulative counters (packets sent, packets the
 * browser reports lost). Judged only over enough packets: on a still screen
 * one lost packet out of three isn't 33% loss.
 */
class LossMeter {
    private var sent = -1L
    private var lost = 0L
    private var last = 0.0

    fun update(sentNow: Long, lostNow: Long): Double {
        if (sent < 0 || sentNow < sent) {
            sent = sentNow
            lost = lostNow
            return 0.0
        }
        val ds = sentNow - sent
        if (ds < MIN_PACKETS) return last
        val dl = (lostNow - lost).coerceAtLeast(0)
        sent = sentNow
        lost = lostNow
        last = (dl.toDouble() / ds).coerceIn(0.0, 1.0)
        return last
    }

    companion object {
        const val MIN_PACKETS = 50
    }
}

/** The `{"t":"rate"}` message the viewer's stats overlay shows (as the Rust agent sends). */
fun rateMessage(kbps: Int, loss: Double, rttMs: Double?): JsonObject = buildJsonObject {
    put("t", "rate")
    put("kbps", kbps)
    put("loss", (loss * 1000).roundToLong() / 10.0)
    if (rttMs != null) put("rttMs", rttMs.roundToLong()) else put("rttMs", JsonNull)
    put("queueMs", JsonNull)
    put("fast", false)
}

/** The video codec the answer settled on (its first payload type on m=video), e.g. "H264". */
fun answerCodec(sdp: String): String? {
    val lines = sdp.split("\r\n", "\n")
    val pt = lines.firstOrNull { it.startsWith("m=video ") }?.split(" ")?.getOrNull(3) ?: return null
    return lines.firstOrNull { it.startsWith("a=rtpmap:$pt ") }?.substringAfter(' ')?.substringBefore('/')
}
