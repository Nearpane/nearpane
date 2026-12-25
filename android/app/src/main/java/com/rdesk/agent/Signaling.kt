package com.rdesk.agent

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * The outbound websocket to the signaling server (wss://<server>/ws/agent?id=…),
 * reconnecting with backoff like the Rust agent. Every [AgentCore] call runs
 * on [loop], one thread.
 */
class Signaling(private val url: String, private val onState: (String) -> Unit) {
    val loop = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "rdesk-signaling") }.apply {
        // A pending reconnect must not hold up stop().
        executeExistingDelayedTasksAfterShutdownPolicy = false
    }
    lateinit var core: AgentCore

    private val http = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    @Volatile private var ws: WebSocket? = null
    private var stopped = false
    private var backoffS = 1L
    private var connectedAt = 0L
    private var timers = listOf<ScheduledFuture<*>>()

    fun post(block: () -> Unit) {
        if (!loop.isShutdown) loop.execute { runCatching(block).onFailure { android.util.Log.e(TAG, "signaling loop", it) } }
    }

    /** Thread-safe; dropped while disconnected (as the server would drop them anyway). */
    fun send(msg: JsonObject) {
        ws?.send(msg.toString())
    }

    fun start() = post { connect() }

    /** Ends every session and waits for that, so WebRTC can be torn down after. */
    fun stop() {
        post {
            stopped = true
            timers.forEach { it.cancel(false) }
            core.endAll()
            ws?.close(1000, "stopped")
            ws = null
        }
        loop.shutdown()
        loop.awaitTermination(3, TimeUnit.SECONDS)
    }

    private fun connect() {
        if (stopped) return
        onState("Connecting…")
        connectedAt = System.currentTimeMillis()
        val socket = http.newWebSocket(Request.Builder().url(url).build(), Listener())
        ws = socket
        // Queued now, sent once the socket opens: register first, then status and enroll.
        for (m in core.greeting()) socket.send(m.toString())
        timers = listOf(
            loop.scheduleWithFixedDelay(Runnable { post { send(buildJsonObject { put("type", "keepalive") }) } }, 25, 25, TimeUnit.SECONDS),
            loop.scheduleWithFixedDelay(Runnable { post { core.reportStatus() } }, 300, 300, TimeUnit.SECONDS),
        )
    }

    private fun closed(socket: WebSocket, why: String) = post {
        if (socket !== ws) return@post
        ws = null
        timers.forEach { it.cancel(false) }
        core.endUnconnected()
        if (stopped) return@post
        if (System.currentTimeMillis() - connectedAt > 60_000) backoffS = 1
        onState("Disconnected ($why); retrying in ${backoffS}s")
        android.util.Log.w(TAG, "signaling closed: $why")
        loop.schedule(Runnable { post { connect() } }, backoffS, TimeUnit.SECONDS)
        backoffS = (backoffS * 2).coerceAtMost(30)
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            onState("Connected")
        }

        override fun onMessage(webSocket: WebSocket, text: String) = post {
            if (webSocket === ws) {
                if (text.contains("\"registered\"")) onState("Online")
                core.handle(text)
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            closed(webSocket, if (reason.isNotEmpty()) reason else "closed ($code)")
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = closed(webSocket, "closed")

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
            closed(webSocket, t.message ?: t.javaClass.simpleName)
    }

    companion object {
        const val TAG = "rdesk"
    }
}
