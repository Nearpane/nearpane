package com.rdesk.agent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.view.Surface
import org.webrtc.CapturerObserver
import org.webrtc.SurfaceTextureHelper
import org.webrtc.ThreadUtils
import org.webrtc.VideoCapturer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink

/**
 * Screen capture into libwebrtc, like its ScreenCapturerAndroid, except that
 * a size change (rotation) resizes the virtual display instead of creating a
 * new one: Android 14+ lets a MediaProjection create its virtual display only
 * once, and throws on the second.
 */
class ScreenCapture(private val permission: Intent, private val onStop: () -> Unit) : VideoCapturer, VideoSink {
    private lateinit var helper: SurfaceTextureHelper
    private lateinit var observer: CapturerObserver
    private lateinit var manager: MediaProjectionManager
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var width = 0
    private var height = 0

    private val callback = object : MediaProjection.Callback() {
        override fun onStop() = this@ScreenCapture.onStop()
    }

    @Synchronized
    override fun initialize(helper: SurfaceTextureHelper, context: Context, observer: CapturerObserver) {
        this.helper = helper
        this.observer = observer
        manager = context.getSystemService(MediaProjectionManager::class.java)
    }

    @Synchronized
    override fun startCapture(width: Int, height: Int, ignoredFps: Int) {
        this.width = width
        this.height = height
        val p = manager.getMediaProjection(Activity.RESULT_OK, permission) ?: error("screen capture permission was refused")
        projection = p
        // Android 14+: the callback must be registered before the virtual display is created.
        p.registerCallback(callback, helper.handler)
        helper.setTextureSize(width, height)
        display = p.createVirtualDisplay(
            "rdesk", width, height, DPI, FLAGS, Surface(helper.surfaceTexture), null, null,
        )
        observer.onCapturerStarted(true)
        helper.startListening(this)
    }

    /** A new size (the phone rotated): the same virtual display, resized. */
    @Synchronized
    override fun changeCaptureFormat(width: Int, height: Int, ignoredFps: Int) {
        if (width == this.width && height == this.height) return
        this.width = width
        this.height = height
        val d = display ?: return
        ThreadUtils.invokeAtFrontUninterruptibly(helper.handler, Runnable {
            helper.setTextureSize(width, height)
            d.resize(width, height, DPI)
        })
    }

    @Synchronized
    override fun stopCapture() {
        ThreadUtils.invokeAtFrontUninterruptibly(helper.handler, Runnable {
            helper.stopListening()
            observer.onCapturerStopped()
            display?.release()
            display = null
            projection?.let {
                // Unregister first, or stopping calls onStop.
                it.unregisterCallback(callback)
                it.stop()
            }
            projection = null
        })
    }

    override fun dispose() {}

    override fun isScreencast() = true

    /** On the SurfaceTextureHelper's thread. */
    override fun onFrame(frame: VideoFrame) = observer.onFrameCaptured(frame)

    companion object {
        private const val DPI = 400
        private const val FLAGS = DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC or DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION
    }
}
