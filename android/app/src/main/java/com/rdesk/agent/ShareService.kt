package com.rdesk.agent

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.os.StatFs
import android.os.SystemClock
import android.provider.Settings
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.AudioDeviceModule
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import org.webrtc.audio.JavaAudioDeviceModule

/**
 * Shares the screen while it runs: MediaProjection capture into libwebrtc,
 * the signaling connection, and input to [InputService]. A foreground
 * service, as Android requires for screen capture.
 *
 * Capture starts once per "Start sharing" and runs until "Stop": Android 14+
 * lets a screen-capture consent be used only once, so it can't be restarted
 * per browser session. Capture only produces frames when the screen changes.
 */
class ShareService : Service() {
    private lateinit var store: ConfigStore
    private var signaling: Signaling? = null
    private var core: AgentCore? = null
    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var adm: AudioDeviceModule? = null
    private var capturer: ScreenCapture? = null
    private var helper: SurfaceTextureHelper? = null
    private var source: VideoSource? = null
    private var track: VideoTrack? = null
    private var repeater: FrameRepeater? = null

    @Volatile private var map = ScreenMap(0, 0, 0, 0)
    @Volatile private var opts = StreamOpts()
    private val interp = InputInterpreter { map }

    /** RTT probes and link reports for every peer. */
    private var ticker: ScheduledExecutorService? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = ConfigStore(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                shutdown()
                return START_NOT_STICKY
            }
            // From the notification: the person holding the phone ends the viewing.
            ACTION_DISCONNECT -> {
                signaling?.let { sig -> sig.post { core?.endViewing(DISCONNECT_REASON) } }
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val data = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(EXTRA_PROJECTION, Intent::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra<Intent>(EXTRA_PROJECTION)
                if (data == null || signaling != null) return START_NOT_STICKY
                // Must be in the foreground (type mediaProjection) before capture starts.
                if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
                else startForeground(NOTIFICATION_ID, notification())
                try {
                    start(data)
                } catch (e: Exception) {
                    Log.e(TAG, "could not start sharing", e)
                    ShareState.server = "Could not start: ${e.message}"
                    shutdown()
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun start(projection: Intent) {
        val cfg = store.load() ?: error("set the server first")
        store.settingsJson?.let { runCatching { settings(Json.parseToJsonElement(it).jsonObject) } }

        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(applicationContext).createInitializationOptions())
        val egl = EglBase.create().also { this.egl = it }
        val adm = JavaAudioDeviceModule.builder(this).createAudioDeviceModule().also { this.adm = it }
        val factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(adm)
            // Hardware encoders; H.264 where the phone has one, else VP8/VP9.
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, false))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
            .also { this.factory = it }

        val capturer = ScreenCapture(projection) {
            Log.i(TAG, "screen capture stopped by the system or the user")
            startService(Intent(this@ShareService, ShareService::class.java).setAction(ACTION_STOP))
        }.also { this.capturer = it }
        val source = factory.createVideoSource(true).also { this.source = it }
        val helper = SurfaceTextureHelper.create("rdesk-capture", egl.eglBaseContext).also { this.helper = it }
        val repeater = FrameRepeater(source.capturerObserver) { opts.fps }.also { this.repeater = it }
        capturer.initialize(helper, this, repeater)
        updateMap()
        capturer.startCapture(map.videoW, map.videoH, opts.fps)
        this.track = factory.createVideoTrack("screen", source)

        ticker = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "rdesk-stats") }
        val sig = Signaling(cfg.agentWsUrl) { state ->
            ShareState.server = state
            ShareState.changed()
        }
        val core = AgentCore(cfg, Io(sig))
        sig.core = core
        this.core = core
        signaling = sig
        ShareState.sharing = true
        ShareState.changed()
        sig.start()
        Log.i(TAG, "sharing ${map.screenW}x${map.screenH} as ${map.videoW}x${map.videoH}; device ${cfg.deviceId}")
    }

    @Suppress("DEPRECATION")
    private fun screenSize(): Pair<Int, Int> {
        val d = getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
        val m = DisplayMetrics()
        d.getRealMetrics(m)
        return m.widthPixels to m.heightPixels
    }

    private fun updateMap() {
        val (sw, sh) = screenSize()
        val (vw, vh) = Sdp.captureSize(sw, sh, MAX_LONG_SIDE)
        map = ScreenMap(vw, vh, sw, sh)
        ShareState.screenSize = sw to sh
    }

    /** Rotation: capture at the new orientation (the browser sees an in-stream size change). */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val c = capturer ?: return
        val before = map
        updateMap()
        if (map != before) {
            c.changeCaptureFormat(map.videoW, map.videoH, opts.fps)
            signaling?.post { core?.reportStatus() }
        }
    }

    private fun settings(s: JsonObject) {
        fun num(k: String, lo: Int, hi: Int, def: Int) = ((s[k] as? JsonPrimitive)?.intOrNull ?: def).coerceIn(lo, hi)
        // Applied per session by the encoder's caps (a viewer may pick a higher frame rate).
        opts = StreamOpts(fps = num("fps", 5, 60, 30), bitrateKbps = num("bitrateKbps", 300, 50_000, 4000))
    }

    private fun shutdown() {
        signaling?.stop()
        signaling = null
        core = null
        ticker?.shutdownNow()
        ticker = null
        try {
            capturer?.stopCapture()
        } catch (e: Exception) {
            Log.w(TAG, "stop capture: $e")
        }
        capturer?.dispose()
        capturer = null
        repeater?.dispose()
        repeater = null
        track?.dispose()
        track = null
        source?.dispose()
        source = null
        helper?.dispose()
        helper = null
        factory?.dispose()
        factory = null
        adm?.release()
        adm = null
        egl?.release()
        egl = null
        ShareState.sharing = false
        ShareState.viewing = false
        ShareState.viewer = null
        ShareState.server = "Not sharing"
        ShareState.changed()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        if (signaling != null) shutdown()
        super.onDestroy()
    }

    private inner class Io(private val sig: Signaling) : AgentIo {
        override fun send(msg: JsonObject) = sig.send(msg)

        override fun startPeer(sid: String, iceServers: JsonArray, key: ByteArray): Peer {
            val f = factory ?: error("not sharing")
            val t = track ?: error("not sharing")
            val tick = ticker ?: error("not sharing")
            return WebRtcPeer(
                sid, f, t, iceServers, key, opts, tick,
                send = sig::send,
                onInput = { v ->
                    val cmds = synchronized(interp) { interp.handle(v, SystemClock.uptimeMillis()) }
                    InputService.instance?.run(cmds)
                },
                onEnd = { reason -> sig.post { core?.endSession(sid, reason) } },
                onKeyframeWanted = { repeater?.kick() },
            )
        }

        override fun statusInfo(): JsonObject {
            val am = getSystemService(ActivityManager::class.java)
            val mem = ActivityManager.MemoryInfo().also(am::getMemoryInfo)
            val disk = runCatching { StatFs(Environment.getDataDirectory().path) }.getOrNull()
            return buildJsonObject {
                put("hostname", Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL)
                put("os", "android")
                put("desktop", "Android ${Build.VERSION.RELEASE} (${Build.MANUFACTURER} ${Build.MODEL})")
                put("version", BuildConfig.VERSION_NAME)
                put("build", BuildConfig.RDESK_BUILD)
                put("commit", BuildConfig.RDESK_COMMIT)
                put("platform", "android")
                put("update", JsonObject(emptyMap()))
                put("screen", buildJsonArray { add(JsonPrimitive(map.screenW)); add(JsonPrimitive(map.screenH)) })
                put("system", buildJsonObject {
                    put("osName", "Android")
                    put("osVersion", Build.VERSION.RELEASE)
                    put("cpu", if (Build.VERSION.SDK_INT >= 31) Build.SOC_MODEL else Build.HARDWARE)
                    put("cores", Runtime.getRuntime().availableProcessors())
                    put("memTotal", mem.totalMem)
                    put("memUsed", mem.totalMem - mem.availMem)
                    if (disk != null) {
                        put("diskTotal", disk.totalBytes)
                        put("diskFree", disk.availableBytes)
                    }
                    put("uptime", SystemClock.elapsedRealtime() / 1000)
                })
            }
        }

        override fun saveConfig(cfg: Config) = store.save(cfg)

        override fun applySettings(settings: JsonObject) {
            store.settingsJson = settings.toString()
            settings(settings)
            Log.i(TAG, "settings: ${opts.fps} fps / ${opts.bitrateKbps} kbps")
        }

        override val actions: List<String>
            get() = buildList {
                add(ACTION_MESSAGE)
                if (Build.VERSION.SDK_INT >= 28 && InputService.instance != null) add(ACTION_LOCK)
            }

        override fun runAction(action: String, text: String, from: String, done: (String?) -> Unit) {
            when (action) {
                ACTION_MESSAGE -> {
                    val nm = getSystemService(NotificationManager::class.java)
                    nm.notify(
                        MESSAGE_ID,
                        Notification.Builder(this@ShareService, CHANNEL_MESSAGES)
                            .setSmallIcon(R.drawable.ic_share)
                            .setContentTitle("Message from $from")
                            .setContentText(text)
                            .setStyle(Notification.BigTextStyle().bigText(text))
                            .setAutoCancel(true)
                            .build(),
                    )
                    done(null)
                }
                ACTION_LOCK -> done(if (InputService.instance?.lockScreen() == true) null else "control isn't turned on")
                else -> done("this agent can't do \"$action\"")
            }
        }

        override fun viewing(active: Boolean, who: String) {
            repeater?.viewing = active
            ShareState.viewing = active
            ShareState.viewer = if (active) who else null
            ShareState.changed()
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
        }

        override fun nowMs() = System.currentTimeMillis()

        override fun log(msg: String) {
            Log.i(TAG, msg)
        }
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_SHARING, "Screen sharing", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CHANNEL_MESSAGES, "Messages from the dashboard", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, ShareService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val viewer = ShareState.viewer
        val b = Notification.Builder(this, CHANNEL_SHARING)
            .setSmallIcon(R.drawable.ic_share)
            .setContentIntent(open)
            .setOngoing(true)
        if (viewer != null) {
            val disconnect = PendingIntent.getService(this, 2, Intent(this, ShareService::class.java).setAction(ACTION_DISCONNECT), PendingIntent.FLAG_IMMUTABLE)
            b.setContentTitle("Being viewed: ${viewerLabel(viewer)}")
                .setContentText("They can see and control this phone.")
                .addAction(Notification.Action.Builder(null, "Disconnect", disconnect).build())
        } else {
            b.setContentTitle("rdesk is sharing this screen")
                .setContentText("Viewers with the connect link can see and control it.")
        }
        return b.addAction(Notification.Action.Builder(null, "Stop sharing", stop).build()).build()
    }

    companion object {
        const val TAG = "rdesk"
        const val ACTION_START = "com.rdesk.agent.START"
        const val ACTION_STOP = "com.rdesk.agent.STOP"
        const val ACTION_DISCONNECT = "com.rdesk.agent.DISCONNECT"

        /** Starts with "disconnected by ": the viewer shows it and doesn't reconnect. */
        const val DISCONNECT_REASON = "disconnected by the person at the phone"

        /** "link" means whoever has the connect link. */
        fun viewerLabel(who: String) = if (who == "link") "someone with the connect link" else who
        const val EXTRA_PROJECTION = "projection"
        const val NOTIFICATION_ID = 1
        const val MESSAGE_ID = 2
        const val CHANNEL_SHARING = "sharing"
        const val CHANNEL_MESSAGES = "messages"
        const val ACTION_MESSAGE = "message"
        const val ACTION_LOCK = "lock"

        /** Longest video side; phones are often 2400+ pixels tall. */
        const val MAX_LONG_SIDE = 1920

        fun start(context: Context, projection: Intent) {
            context.startForegroundService(Intent(context, ShareService::class.java).setAction(ACTION_START).putExtra(EXTRA_PROJECTION, projection))
        }

        fun stop(context: Context) {
            context.startService(Intent(context, ShareService::class.java).setAction(ACTION_STOP))
        }
    }
}
