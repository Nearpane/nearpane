package com.rdesk.agent

import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import org.webrtc.CapturerObserver
import org.webrtc.VideoFrame

/**
 * When frames go out again (pure: unit-tested).
 *
 * MediaProjection delivers a frame only when the screen changes. On a still
 * screen the browser then gets nothing: after a few seconds it asks for a
 * keyframe (PLI), which the encoder can't make without an input frame, and
 * some phone encoders hold the last frame until the next one arrives, so a
 * tap's result shows only when something else changes. Like the Rust agent,
 * keep frames flowing at the full rate for a while after the picture last
 * changed, then one a second.
 */
class RepeatPolicy(private val fps: () -> Int) {
    fun due(nowMs: Long, lastNewMs: Long, lastSentMs: Long): Boolean {
        val gap = nowMs - lastSentMs
        return if (nowMs - lastNewMs < ACTIVE_MS) gap >= 1000L / fps().coerceIn(1, 60) else gap >= IDLE_GAP_MS
    }

    companion object {
        /** Full rate for this long after the last real frame. */
        const val ACTIVE_MS = 1000L

        /** Then one frame this often. */
        const val IDLE_GAP_MS = 1000L
    }
}

/**
 * Sits between the screen capturer and the video source: passes each frame
 * on as an I420 copy (so the capturer's texture is free again at once, and
 * the encoder always sees the same kind of input: switching between texture
 * and I420 frames resets Android's hardware encoder) and re-sends the latest
 * copy per [RepeatPolicy] while someone is viewing.
 */
class FrameRepeater(private val out: CapturerObserver, private val fps: () -> Int) : CapturerObserver {
    private val policy = RepeatPolicy(fps)
    private val thread = HandlerThread("rdesk-repeat").apply { start() }
    private val handler = Handler(thread.looper)
    private val lock = Any()
    private var last: VideoFrame.I420Buffer? = null
    private var rotation = 0
    private var lastNewMs = 0L
    private var lastSentMs = 0L
    private var lastTsNs = 0L

    @Volatile var viewing = false
        set(v) {
            field = v
            if (v) kick()
        }

    private val tick = object : Runnable {
        override fun run() {
            synchronized(lock) {
                val now = SystemClock.uptimeMillis()
                if (viewing && last != null && policy.due(now, lastNewMs, lastSentMs)) sendLocked(now)
            }
            handler.postDelayed(this, 1000L / fps().coerceIn(1, 60))
        }
    }
    init {
        handler.post(tick)
    }

    override fun onCapturerStarted(success: Boolean) = out.onCapturerStarted(success)

    override fun onCapturerStopped() = out.onCapturerStopped()

    override fun onFrameCaptured(frame: VideoFrame) {
        // Kept even while nobody watches (the screen only sends frames when
        // it changes): a new viewer gets the current picture right away.
        val copy = frame.buffer.toI420() ?: return
        synchronized(lock) {
            last?.release()
            last = copy
            rotation = frame.rotation
            lastNewMs = SystemClock.uptimeMillis()
            if (viewing) sendLocked(lastNewMs)
        }
    }

    /** Send the latest picture now (a new viewer, a keyframe request). */
    fun kick() {
        handler.post {
            synchronized(lock) {
                if (last != null) sendLocked(SystemClock.uptimeMillis())
            }
        }
    }

    private fun sendLocked(nowMs: Long) {
        val buf = last ?: return
        // Timestamps must keep increasing, repeats included.
        val ts = maxOf(System.nanoTime(), lastTsNs + 1)
        lastTsNs = ts
        lastSentMs = nowMs
        out.onFrameCaptured(VideoFrame(buf, rotation, ts))
    }

    fun dispose() {
        handler.removeCallbacksAndMessages(null)
        thread.quitSafely()
        synchronized(lock) {
            last?.release()
            last = null
        }
    }
}
