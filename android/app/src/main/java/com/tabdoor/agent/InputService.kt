package com.tabdoor.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Injects the browser's input: touch gestures (dispatchGesture), Back/Home/
 * Recents (global actions) and text into the focused field (ACTION_SET_TEXT).
 * Android allows this only to an accessibility service the user turned on.
 */
class InputService : AccessibilityService() {
    private val main = Handler(Looper.getMainLooper())
    private val queue = ArrayDeque<Command>()
    private var busy = false

    override fun onServiceConnected() {
        instance = this
        ShareState.changed()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        ShareState.changed()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}

    override fun onInterrupt() {}

    /** From any thread. */
    fun run(cmds: List<Command>) {
        if (cmds.isEmpty()) return
        main.post { cmds.forEach(::one) }
    }

    private fun one(c: Command) {
        when (c) {
            is Command.Gesture, is Command.Scroll -> {
                // Merge wheel notches that arrive while a swipe is running.
                val last = queue.lastOrNull()
                if (c is Command.Scroll && last is Command.Scroll) {
                    queue.removeLast()
                    queue.addLast(last.copy(dx = last.dx + c.dx, dy = last.dy + c.dy))
                } else if (queue.size < 50) {
                    queue.addLast(c)
                }
                next()
            }
            Command.Cancel -> queue.clear()
            is Command.Global -> global(c.nav)
            is Command.SetClipboard -> try {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("Tabdoor", c.text))
            } catch (e: Exception) {
                Log.d(TAG, "clipboard: $e")
            }
            else -> edit(c)
        }
    }

    private fun global(nav: Nav) {
        val action = when (nav) {
            Nav.BACK -> GLOBAL_ACTION_BACK
            Nav.HOME -> GLOBAL_ACTION_HOME
            Nav.RECENTS -> GLOBAL_ACTION_RECENTS
            Nav.NOTIFICATIONS -> GLOBAL_ACTION_NOTIFICATIONS
            Nav.LOCK -> if (Build.VERSION.SDK_INT >= 28) GLOBAL_ACTION_LOCK_SCREEN else return
        }
        performGlobalAction(action)
    }

    fun lockScreen(): Boolean = Build.VERSION.SDK_INT >= 28 && performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)

    private fun next() {
        if (busy) return
        val c = queue.removeFirstOrNull() ?: return
        val (w, h) = ShareState.screenSize
        val done = object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) = finished()
            override fun onCancelled(gestureDescription: GestureDescription?) = finished()
        }
        val stroke: GestureDescription.StrokeDescription
        var then: (() -> Unit)? = null
        when (c) {
            is Command.Scroll -> {
                if (InputInterpreter.isZero(c) || w <= 0) return next()
                val (a, b) = InputInterpreter.scrollSwipe(c, w, h)
                stroke = GestureDescription.StrokeDescription(Path().apply { moveTo(a.first, a.second); lineTo(b.first, b.second) }, 0, 250)
            }
            is Command.Gesture -> {
                val p = c.points
                val start = Path().apply { moveTo(p[0].first, p[0].second) }
                val moving = Path().apply {
                    moveTo(p[0].first, p[0].second)
                    for (q in p.drop(1)) lineTo(q.first, q.second)
                }
                stroke = when {
                    c.moveMs == 0L -> GestureDescription.StrokeDescription(start, 0, c.holdMs)
                    c.holdMs == 0L -> GestureDescription.StrokeDescription(moving, 0, c.moveMs)
                    else -> GestureDescription.StrokeDescription(start, 0, c.holdMs, true).also { first ->
                        // Hold, then move without lifting the finger.
                        then = {
                            val rest = first.continueStroke(moving, 0, c.moveMs, false)
                            if (!dispatchGesture(GestureDescription.Builder().addStroke(rest).build(), done, main)) finished()
                        }
                    }
                }
            }
            else -> return next()
        }
        busy = true
        val cb = then?.let { cont ->
            object : AccessibilityService.GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) = cont()
                override fun onCancelled(gestureDescription: GestureDescription?) = finished()
            }
        } ?: done
        try {
            if (!dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), cb, main)) finished()
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "gesture: $e")
            finished()
        }
    }

    private fun finished() {
        busy = false
        next()
    }

    private fun focused(): AccessibilityNodeInfo? {
        rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { return it }
        for (w in windows) w.root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { return it }
        return null
    }

    private fun edit(c: Command) {
        val node = focused() ?: return
        if (c == Command.Enter) {
            if (Build.VERSION.SDK_INT >= 30 && node.actionList.contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER)) {
                node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                return
            }
            if ((node.inputType and android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0) return
            return edit(Command.Text("\n"))
        }
        if (!node.isEditable) return
        val text = if (node.isShowingHintText) "" else node.text?.toString() ?: ""
        when (c) {
            Command.SelectAll -> setSelection(node, 0, text.length)
            is Command.MoveCursor -> {
                val pos = (if (node.textSelectionEnd >= 0) node.textSelectionEnd else text.length) + c.delta
                setSelection(node, pos.coerceIn(0, text.length), pos.coerceIn(0, text.length))
            }
            else -> {
                val (newText, cursor) = TextEdit.apply(text, node.textSelectionStart, node.textSelectionEnd, c) ?: return
                val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, newText) }
                if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) setSelection(node, cursor, cursor)
            }
        }
    }

    private fun setSelection(node: AccessibilityNodeInfo, start: Int, end: Int) {
        val args = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end)
        }
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, args)
    }

    companion object {
        const val TAG = "tabdoor"

        @Volatile
        var instance: InputService? = null
            private set
    }
}
