package com.rdesk.agent

import android.util.Log
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.nio.ByteBuffer
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** Stream settings from the dashboard. */
data class StreamOpts(val fps: Int = 30, val bitrateKbps: Int = 4000)

/**
 * One browser session: a send-only video track plus the "input", "mouse" and
 * "file" data channels, like the Rust agent's media.rs. The offer is created
 * once and sent MACed with the session's handshake key.
 */
class WebRtcPeer(
    private val sid: String,
    factory: PeerConnectionFactory,
    track: VideoTrack,
    iceServers: JsonArray,
    private val key: ByteArray,
    private val opts: StreamOpts,
    ticker: ScheduledExecutorService,
    private val send: (JsonObject) -> Unit,
    private val onInput: (JsonObject) -> Unit,
    private val onEnd: (String) -> Unit,
    /** The browser asked for a keyframe (PLI): the encoder needs a frame to make one. */
    private val onKeyframeWanted: () -> Unit = {},
) : Peer {
    private val pc: PeerConnection
    private val transceiver: RtpTransceiver
    private val channels = ArrayList<DataChannel>()
    private val pendingIce = ArrayList<Pair<Int, String>>()
    private var mids = listOf<String>()
    @Volatile private var remoteSet = false
    private var input: DataChannel? = null
    private var mouse: DataChannel? = null

    /** The codec the browser's answer picked, e.g. "H264". */
    @Volatile private var codec: String? = null
    @Volatile private var view = ViewPref()
    private val loss = LossMeter()
    private var plis = 0L

    /** RTT probes: when the last ping left, and the smallest RTT since the last report. */
    private val epoch = System.nanoTime()
    @Volatile private var minRttMs: Double? = null
    private val ticking: ScheduledFuture<*>

    @Volatile
    private var closed = false

    @Volatile
    override var connected = false
        private set

    init {
        val config = PeerConnection.RTCConfiguration(parseIce(iceServers)).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        pc = factory.createPeerConnection(config, Observer()) ?: error("createPeerConnection failed")
        transceiver = pc.addTransceiver(
            track,
            RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf("rdesk")),
        )
        input = channel("input", DataChannel.Init())
        mouse = channel("mouse", DataChannel.Init().apply { ordered = false; maxRetransmits = 0 })
        channel("file", DataChannel.Init())
        ticking = ticker.scheduleWithFixedDelay({ runCatching { tick() } }, 1, 1, TimeUnit.SECONDS)
        pc.createOffer(object : Sdp0() {
            override fun onCreateSuccess(desc: SessionDescription) {
                val sdp = Sdp.preferCodec(desc.description, "H264")
                mids = Sdp.mids(sdp)
                pc.setLocalDescription(object : Sdp0() {
                    override fun onSetSuccess() {
                        send(buildJsonObject {
                            put("type", "offer"); put("sid", sid); put("sdp", sdp); put("mac", Auth.mac(key, "offer", sid, sdp))
                        })
                    }
                }, SessionDescription(SessionDescription.Type.OFFER, sdp))
            }

            override fun onCreateFailure(error: String?) {
                Log.e(TAG, "[$sid] create offer: $error")
                onEnd("agent could not start the stream")
            }
        }, MediaConstraints())
    }

    private fun channel(label: String, init: DataChannel.Init): DataChannel {
        val dc = pc.createDataChannel(label, init) ?: error("create data channel $label")
        channels.add(dc)
        dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) {}
            override fun onStateChange() {
                // What this agent understands beyond keys and clicks (as the Rust agent).
                if (label == "input" && dc.state() == DataChannel.State.OPEN) {
                    reply(dc, caps())
                }
            }

            override fun onMessage(buffer: DataChannel.Buffer) {
                if (buffer.binary) return
                val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
                val v = try {
                    Json.parseToJsonElement(String(bytes, Charsets.UTF_8)).jsonObject
                } catch (_: Exception) {
                    return
                }
                if (label == "file") {
                    Sdp.fileRefusal(v)?.let { reply(dc, it) }
                    return
                }
                when ((v["t"] as? JsonPrimitive)?.contentOrNull) {
                    "pong" -> pong(v)
                    "view" -> {
                        view = ViewPref.parse(v)
                        Log.i(TAG, "[$sid] viewer prefers ${view.picture} picture, ${view.fps?.let { "$it fps" } ?: "automatic frame rate"}")
                        applyOpts()
                    }
                    // The browser is closing the connection and says why (a reconnect,
                    // a route change): end here, so it isn't taken for a broken link.
                    "bye" -> {
                        val reason = (v["reason"] as? JsonPrimitive)?.contentOrNull.orEmpty().take(120)
                        Log.i(TAG, "[$sid] browser is closing the connection: $reason")
                        onEnd("browser: $reason")
                    }
                    "resize", "audio" -> {} // the phone's screen size is what it is; no sound yet
                    else -> onInput(v)
                }
            }
        })
        return dc
    }

    /** What this agent understands beyond keys and clicks (as the Rust agent). */
    private fun caps() = buildJsonObject {
        put("t", "caps")
        put("text", true)
        put("audio", false)
        put("view", true)
        val c = codec
        // libwebrtc encodes H.264 only with the phone's hardware encoder (MediaCodec).
        put("encoder", if (c.equals("H264", true)) "MediaCodec H.264" else "libwebrtc ${c ?: ""}".trim())
        if (c != null) put("codec", c.lowercase())
    }

    private fun nowMs() = (System.nanoTime() - epoch) / 1e6

    private fun pong(v: JsonObject) {
        val ts = (v["ts"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull() ?: return
        val rtt = nowMs() - ts
        if (rtt < 0 || rtt > 60_000) return
        minRttMs = minOf(minRttMs ?: rtt, rtt)
    }

    private fun open(dc: DataChannel?) = dc != null && !closed && dc.state() == DataChannel.State.OPEN

    /** Once a second: an RTT probe on the "mouse" channel, and the link's numbers for the viewer's overlay. */
    private fun tick() {
        if (closed) return
        mouse?.takeIf(::open)?.let { reply(it, buildJsonObject { put("t", "ping"); put("ts", nowMs()) }) }
        pc.getStats { report ->
            var sent = -1L
            var lost = 0L
            var bytes = 0L
            var available: Double? = null
            var pairRtt: Double? = null
            for (s in report.statsMap.values) {
                val m = s.members
                fun num(k: String) = (m[k] as? Number)?.toDouble()
                when (s.type) {
                    "outbound-rtp" -> if (m["kind"] == "video") {
                        sent = num("packetsSent")?.toLong() ?: sent
                        bytes = num("bytesSent")?.toLong() ?: bytes
                        val p = num("pliCount")?.toLong() ?: 0
                        if (p > plis) {
                            plis = p
                            onKeyframeWanted()
                        }
                    }
                    "remote-inbound-rtp" -> if (m["kind"] == "video") lost = num("packetsLost")?.toLong() ?: lost
                    "candidate-pair" -> if (m["nominated"] == true && m["state"] == "succeeded") {
                        available = num("availableOutgoingBitrate")
                        pairRtt = num("currentRoundTripTime")?.times(1000)
                    }
                }
            }
            if (sent < 0) return@getStats
            val l = loss.update(sent, lost)
            val rtt = minRttMs ?: pairRtt
            minRttMs = null
            // The congestion controller's estimate, capped by what we allow.
            val cap = view.apply(opts).bitrateKbps
            val kbps = available?.let { minOf((it / 1000).toInt(), cap) } ?: cap
            input?.takeIf(::open)?.let { reply(it, rateMessage(kbps, l, rtt)) }
        }
    }

    private fun reply(dc: DataChannel, v: JsonObject) {
        dc.send(DataChannel.Buffer(ByteBuffer.wrap(v.toString().toByteArray(Charsets.UTF_8)), false))
    }

    override fun setAnswer(sdp: String) {
        pc.setRemoteDescription(object : Sdp0() {
            override fun onSetSuccess() {
                codec = answerCodec(sdp)
                synchronized(pendingIce) {
                    remoteSet = true
                    pendingIce.forEach { (m, c) -> addIceNow(m, c) }
                    pendingIce.clear()
                }
                applyOpts()
            }

            override fun onSetFailure(error: String?) {
                Log.w(TAG, "[$sid] answer rejected: $error")
                onEnd("bad answer")
            }
        }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
    }

    /** Hold resolution (input coordinates are in video pixels); cap bitrate and frame rate as the viewer prefers. */
    @Synchronized
    private fun applyOpts() {
        if (closed || !remoteSet) return
        val o = view.apply(opts)
        val sender = transceiver.sender
        val p = sender.parameters
        p.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
        for (e in p.encodings) {
            e.maxBitrateBps = o.bitrateKbps * 1000
            e.maxFramerate = o.fps
        }
        if (!sender.setParameters(p)) Log.w(TAG, "[$sid] could not set encoder parameters")
    }

    override fun addIce(mline: Int, candidate: String) {
        if (candidate.isEmpty()) return
        synchronized(pendingIce) {
            if (!remoteSet) {
                if (pendingIce.size < 100) pendingIce.add(mline to candidate)
                return
            }
        }
        addIceNow(mline, candidate)
    }

    private fun addIceNow(mline: Int, candidate: String) {
        pc.addIceCandidate(IceCandidate(mids.getOrElse(mline) { "" }, mline, candidate))
    }

    override fun close() {
        if (closed) return
        closed = true
        ticking.cancel(false)
        channels.forEach { it.unregisterObserver(); it.close(); it.dispose() }
        channels.clear()
        pc.dispose()
    }

    private inner class Observer : PeerConnection.Observer {
        override fun onIceCandidate(c: IceCandidate) {
            send(buildJsonObject { put("type", "ice"); put("sid", sid); put("candidate", c.sdp); put("sdpMLineIndex", c.sdpMLineIndex) })
        }

        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
            Log.i(TAG, "[$sid] connection $newState")
            connected = newState == PeerConnection.PeerConnectionState.CONNECTED
            if (!closed && (newState == PeerConnection.PeerConnectionState.FAILED || newState == PeerConnection.PeerConnectionState.CLOSED)) {
                onEnd("connection lost")
            }
        }

        override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {}
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
        override fun onAddStream(s: MediaStream?) {}
        override fun onRemoveStream(s: MediaStream?) {}
        override fun onDataChannel(dc: DataChannel?) {}
        override fun onRenegotiationNeeded() {} // one offer per session, as in the Rust agent
    }

    private open class Sdp0 : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(error: String?) {
            Log.e(TAG, "create SDP: $error")
        }

        override fun onSetFailure(error: String?) {
            Log.e(TAG, "set SDP: $error")
        }
    }

    companion object {
        const val TAG = "rdesk"

        /** The server's [{urls, username?, credential?}] as libwebrtc ICE servers. */
        fun parseIce(a: JsonArray): List<PeerConnection.IceServer> = a.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val urls = when (val u = o["urls"]) {
                is JsonPrimitive -> listOfNotNull(u.contentOrNull)
                is JsonArray -> u.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                else -> emptyList()
            }
            if (urls.isEmpty()) return@mapNotNull null
            val b = PeerConnection.IceServer.builder(urls)
            (o["username"] as? JsonPrimitive)?.contentOrNull?.let(b::setUsername)
            (o["credential"] as? JsonPrimitive)?.contentOrNull?.let(b::setPassword)
            b.createIceServer()
        }
    }
}
