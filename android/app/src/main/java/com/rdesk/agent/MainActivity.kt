package com.rdesk.agent

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/** Setup and start/stop. Kept to plain framework views: no AndroidX needed. */
class MainActivity : Activity() {
    private lateinit var store: ConfigStore
    private lateinit var server: EditText
    private lateinit var token: EditText
    private lateinit var status: TextView
    private lateinit var control: Button
    private lateinit var share: Button
    private lateinit var link: TextView
    private lateinit var linkOnly: CheckBox
    private lateinit var identity: List<View>
    private lateinit var setup: List<View>
    private lateinit var viewOnly: List<View>
    private val refresh = { render() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ConfigStore(this)
        val pad = (16 * resources.displayMetrics.density).toInt()
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        fun label(t: String, bold: Boolean = false) = TextView(this).apply {
            text = t
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setPadding(0, pad / 2, 0, pad / 4)
        }.also { col.addView(it) }
        fun button(t: String, on: () -> Unit) = Button(this).apply {
            text = t
            setOnClickListener { on() }
        }.also { col.addView(it) }

        label("rdesk: share this phone's screen", bold = true).textSize = 20f
        status = label("")
        label("Server", bold = true)
        server = EditText(this).apply {
            hint = "https://rdesk.example.com"
            inputType = InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_CLASS_TEXT
            setSingleLine()
            setText(store.load()?.webUrl ?: BuildConfig.DEFAULT_SERVER)
        }.also { col.addView(it) }
        label("Dashboard token (optional: adds this phone to your account)")
        token = EditText(this).apply {
            hint = "rdt_…"
            setSingleLine()
        }.also { col.addView(it) }
        val saveButton = button("Save") { save() }

        label("Permissions", bold = true)
        control = button("Turn on remote control") {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            Toast.makeText(this, "Open \"rdesk remote control\" and turn it on", Toast.LENGTH_LONG).show()
        }

        label("Sharing", bold = true)
        share = button("Start sharing") { toggle() }

        label("Connect link (anyone with it can see and control this phone)", bold = true)
        link = label("")
        link.setTextIsSelectable(true)
        link.visibility = View.GONE
        val show = button("Show link") { link.visibility = if (link.visibility == View.VISIBLE) View.GONE else View.VISIBLE }
        val copy = button("Copy link") { copyLink() }
        val send = button("Send link…") {
            val cfg = store.load() ?: return@button
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, cfg.connectLink), "Connect link"))
        }
        linkOnly = CheckBox(this).apply {
            text = "Link only (the dashboard can't let anyone in)"
            setOnCheckedChangeListener { _, checked ->
                val cfg = store.load() ?: return@setOnCheckedChangeListener
                if (cfg.linkOnly != checked) store.save(cfg.copy(linkOnly = checked))
                render()
            }
        }.also { col.addView(it) }
        val reset = button("New key (old links stop working)") {
            val cfg = store.load() ?: return@button
            store.save(cfg.copy(key = Auth.randomB64(32)))
            Toast.makeText(this, "New key saved", Toast.LENGTH_SHORT).show()
            render()
        }
        identity = listOf(server, token, saveButton, linkOnly, reset, show, copy, send)
        setup = listOf(server, token, saveButton)
        viewOnly = listOf(show, copy, send)
        setContentView(ScrollView(this).apply { addView(col) })

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2)
        }
    }

    override fun onResume() {
        super.onResume()
        ShareState.listen(refresh)
        render()
    }

    override fun onPause() {
        ShareState.unlisten(refresh)
        super.onPause()
    }

    private fun save() {
        val urls = Config.serverUrls(server.text.toString())
            ?: return Toast.makeText(this, "Enter the server address, e.g. https://rdesk.example.com", Toast.LENGTH_LONG).show()
        val t = token.text.toString().trim()
        val enroll = if (t.isEmpty()) null else Config.checkToken(t)
            ?: return Toast.makeText(this, "That isn't a dashboard token (they start with rdt_)", Toast.LENGTH_LONG).show()
        val old = store.load()
        val cfg = when {
            old == null -> Config.new(urls.first, urls.second)
            // Another server: the account (and its key) belonged to the old one.
            old.signalUrl != urls.first -> old.copy(signalUrl = urls.first, webUrl = urls.second, serverKey = null, workspace = null)
            else -> old.copy(webUrl = urls.second)
        }
        store.save(if (enroll != null) cfg.copy(enrollToken = enroll) else cfg)
        token.setText("")
        Toast.makeText(this, if (enroll != null) "Saved; joins the account when sharing starts" else "Saved", Toast.LENGTH_SHORT).show()
        render()
    }

    private fun toggle() {
        if (ShareState.sharing) return ShareService.stop(this)
        if (store.load() == null) return Toast.makeText(this, "Save the server first", Toast.LENGTH_SHORT).show()
        val mpm = getSystemService(MediaProjectionManager::class.java)
        @Suppress("DEPRECATION")
        startActivityForResult(mpm.createScreenCaptureIntent(), REQUEST_CAPTURE)
    }

    @Deprecated("framework Activity API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_CAPTURE) return
        if (resultCode != RESULT_OK || data == null) {
            Toast.makeText(this, "Screen capture wasn't allowed", Toast.LENGTH_SHORT).show()
            return
        }
        ShareService.start(this, data)
    }

    private fun copyLink() {
        val cfg = store.load() ?: return
        val clip = ClipData.newPlainText("rdesk connect link", cfg.connectLink)
        // Keep it out of clipboard previews (Android 13+).
        clip.description.extras = PersistableBundle().apply {
            putBoolean("android.content.extra.IS_SENSITIVE", true) // ClipDescription.EXTRA_IS_SENSITIVE
        }
        getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
        Toast.makeText(this, "Copied", Toast.LENGTH_SHORT).show()
    }

    private fun render() {
        val cfg = store.load()
        val controlOn = InputService.instance != null
        status.text = buildString {
            append(if (cfg == null) "Not set up: enter your server and Save.\n" else "Device ${cfg.deviceId}\n")
            if (cfg?.workspace != null) append("In account workspace \"${cfg.workspace}\" (access: ${cfg.access})\n")
            if (cfg?.enrollToken != null) append("Joins an account when sharing starts\n")
            append("Remote control: ${if (controlOn) "on" else "off (viewers can only watch)"}\n")
            append("Sharing: ${if (ShareState.sharing) ShareState.server else "off"}")
            ShareState.viewer?.let { append("\nBeing viewed by ${ShareService.viewerLabel(it)}") }
        }
        control.text = if (controlOn) "Remote control is on (settings)" else "Turn on remote control"
        share.text = if (ShareState.sharing) "Stop sharing" else "Start sharing"
        link.text = cfg?.connectLink ?: ""
        linkOnly.isChecked = cfg?.linkOnly ?: false
        linkOnly.visibility = if (cfg?.serverKey != null) View.VISIBLE else View.GONE
        // The running service has its own copy of the settings.
        for (v in identity) v.isEnabled = (v in viewOnly || !ShareState.sharing) && (cfg != null || v in setup)
    }

    companion object {
        const val REQUEST_CAPTURE = 1
    }
}
