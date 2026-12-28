package com.tabdoor.agent

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

/** SDP and data-channel helpers that need no WebRTC library (unit-tested). */
object Sdp {
    /**
     * Put [codec]'s payload types (and their RTX) first on every m=video line,
     * so the browser picks it. Munged before setLocalDescription, so the SDP
     * we MAC is the one in use.
     */
    fun preferCodec(sdp: String, codec: String): String {
        val lines = sdp.split("\r\n")
        val wanted = HashSet<String>()
        val rtpmap = Regex("^a=rtpmap:(\\d+) ([^/]+)/")
        for (l in lines) rtpmap.find(l)?.let { if (it.groupValues[2].equals(codec, true)) wanted.add(it.groupValues[1]) }
        if (wanted.isEmpty()) return sdp
        val apt = Regex("^a=fmtp:(\\d+) apt=(\\d+)")
        val rtx = lines.mapNotNull { l -> apt.find(l)?.takeIf { it.groupValues[2] in wanted }?.groupValues?.get(1) }.toSet()
        return lines.joinToString("\r\n") { l ->
            if (!l.startsWith("m=video ")) return@joinToString l
            val parts = l.split(" ")
            if (parts.size <= 3) return@joinToString l
            val pts = parts.drop(3)
            val first = pts.filter { it in wanted || it in rtx }
            (parts.take(3) + first + pts.filter { it !in first }).joinToString(" ")
        }
    }

    /** The a=mid of each m= section, in order (sdpMLineIndex -> mid). */
    fun mids(sdp: String): List<String> {
        val out = ArrayList<String>()
        var inMedia = false
        for (l in sdp.split("\r\n", "\n")) {
            if (l.startsWith("m=")) {
                if (inMedia) out.add("")
                inMedia = true
            } else if (l.startsWith("a=mid:") && inMedia) {
                out.add(l.removePrefix("a=mid:").trim())
                inMedia = false
            }
        }
        if (inMedia) out.add("")
        return out
    }

    /** Reply on the "file" channel: file transfer isn't available on Android (yet). */
    fun fileRefusal(v: JsonObject): JsonObject? {
        val off = "file transfer isn't supported on Android"
        return when ((v["t"] as? JsonPrimitive)?.contentOrNull) {
            "put" -> buildJsonObject { put("t", "put-err"); put("id", v["id"] ?: JsonNull); put("error", off) }
            "get" -> buildJsonObject { put("t", "file-err"); put("id", v["id"] ?: JsonPrimitive(0)); put("error", off) }
            "paste-files" -> buildJsonObject { put("t", "paste-ready"); put("batch", v["batch"] ?: JsonNull); put("ok", false) }
            else -> null
        }
    }

    /** Capture size for a screen: long side at most [maxLong], both multiples of 16 (hardware encoders like that). */
    fun captureSize(screenW: Int, screenH: Int, maxLong: Int): Pair<Int, Int> {
        val scale = minOf(1.0, maxLong.toDouble() / maxOf(screenW, screenH))
        fun r(v: Int) = maxOf(16, ((v * scale) / 16).toInt() * 16)
        return r(screenW) to r(screenH)
    }
}
