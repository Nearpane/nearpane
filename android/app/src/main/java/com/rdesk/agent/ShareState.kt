package com.rdesk.agent

import android.os.Handler
import android.os.Looper

/** What the screen shows: shared between the service and the activity (same process). */
object ShareState {
    @Volatile var sharing = false
    @Volatile var server = "Not sharing"
    @Volatile var viewing = false

    /** Who is viewing: a pass's user (email, share link), or "link". */
    @Volatile var viewer: String? = null

    /** Real screen size in pixels (for gestures). */
    @Volatile var screenSize = 0 to 0

    private val main = Handler(Looper.getMainLooper())
    private val listeners = LinkedHashSet<() -> Unit>()

    fun listen(l: () -> Unit) = synchronized(listeners) { listeners.add(l) }
    fun unlisten(l: () -> Unit) = synchronized(listeners) { listeners.remove(l) }

    fun changed() {
        main.post { synchronized(listeners) { listeners.toList() }.forEach { it() } }
    }
}
