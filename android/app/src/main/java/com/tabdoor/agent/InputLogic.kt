package com.tabdoor.agent

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Video frame size vs. the real screen: maps browser coordinates to screen pixels. */
data class ScreenMap(val videoW: Int, val videoH: Int, val screenW: Int, val screenH: Int) {
    /**
     * The browser sends positions in video pixels. The capture keeps the
     * screen's aspect ratio inside the video (letterboxed if it rounds differently).
     */
    fun toScreen(x: Int, y: Int): Pair<Float, Float> {
        if (videoW <= 0 || videoH <= 0 || screenW <= 0 || screenH <= 0) return 0f to 0f
        val s = min(videoW.toFloat() / screenW, videoH.toFloat() / screenH)
        val ox = (videoW - screenW * s) / 2
        val oy = (videoH - screenH * s) / 2
        val sx = ((x - ox) / s).coerceIn(0f, screenW - 1f)
        val sy = ((y - oy) / s).coerceIn(0f, screenH - 1f)
        return sx to sy
    }
}

enum class Nav { BACK, HOME, RECENTS, NOTIFICATIONS, LOCK }

/** What the accessibility service should do. Coordinates are screen pixels. */
sealed interface Command {
    /** Touch down at the first point, stay [holdMs], then move along the rest over [moveMs]. */
    data class Gesture(val points: List<Pair<Float, Float>>, val holdMs: Long, val moveMs: Long) : Command

    /** Mouse wheel at a point, in notches (positive = down / right). */
    data class Scroll(val x: Float, val y: Float, val dx: Int, val dy: Int) : Command
    data class Global(val nav: Nav) : Command
    data class Text(val text: String) : Command
    data object Backspace : Command
    data object DeleteForward : Command
    data object Enter : Command
    data class MoveCursor(val delta: Int) : Command
    data object SelectAll : Command

    /** Put text from the browser's clipboard into the focused field. */
    data class Paste(val text: String) : Command
    data class SetClipboard(val text: String) : Command
    data object Cancel : Command
}

/**
 * Turns the browser's input messages (agent/src/input.rs wire format) into
 * touch gestures and text edits. A press-move-release with the left button
 * becomes one gesture, sent when the button is released (Android can't
 * inject a touch that is still open-ended).
 */
class InputInterpreter(private val map: () -> ScreenMap) {
    private var pos = 0 to 0
    private var down = false
    private var downAt = 0L
    private var firstMoveAt = 0L
    private val points = ArrayList<Pair<Float, Float>>()
    private val mods = HashSet<String>()
    private var clip: String? = null

    fun handle(v: JsonObject, nowMs: Long): List<Command> {
        fun i(k: String) = (v[k] as? JsonPrimitive)?.intOrNull ?: 0
        fun s(k: String) = (v[k] as? JsonPrimitive)?.contentOrNull ?: ""
        return when (s("t")) {
            "mm" -> {
                pos = i("x") to i("y")
                if (down) addPoint(nowMs)
                emptyList()
            }
            "md" -> when (i("b")) {
                0 -> {
                    down = true
                    downAt = nowMs
                    firstMoveAt = 0
                    points.clear()
                    points.add(map().toScreen(pos.first, pos.second))
                    emptyList()
                }
                1 -> listOf(Command.Global(Nav.HOME))
                2, 3 -> listOf(Command.Global(Nav.BACK))
                else -> emptyList()
            }
            "mu" -> if (i("b") == 0 && down) {
                down = false
                addPoint(nowMs)
                listOf(gesture(nowMs))
            } else emptyList()
            "wh" -> {
                val (x, y) = map().toScreen(pos.first, pos.second)
                listOf(Command.Scroll(x, y, i("dx"), i("dy")))
            }
            "kd" -> key(s("code"))
            // Text in any language (phone keyboards, IMEs); announced with {"t":"caps","text":true}.
            "text" -> s("s").take(MAX_TEXT).let { if (it.isEmpty()) emptyList() else listOf(Command.Text(it)) }
            "ku" -> {
                mods.remove(s("code"))
                emptyList()
            }
            "clip" -> {
                val t = s("text")
                clip = t
                listOf(Command.SetClipboard(t))
            }
            "reset" -> {
                down = false
                mods.clear()
                listOf(Command.Cancel)
            }
            else -> emptyList()
        }
    }

    private fun slop(): Float {
        val m = map()
        return max(8f, min(m.screenW, m.screenH) * 0.015f)
    }

    private fun addPoint(nowMs: Long) {
        val p = map().toScreen(pos.first, pos.second)
        val last = points.last()
        if (hypot(p.first - last.first, p.second - last.second) < 2f) return
        if (firstMoveAt == 0L && hypot(p.first - points[0].first, p.second - points[0].second) >= slop()) firstMoveAt = nowMs
        points.add(p)
    }

    private fun gesture(nowMs: Long): Command.Gesture {
        val held = nowMs - downAt
        val start = points[0]
        if (firstMoveAt == 0L) {
            // A tap, or a long press if held.
            return Command.Gesture(listOf(start), holdMs = held.coerceIn(TAP_MS, MAX_MS), moveMs = 0)
        }
        // Held still before moving (e.g. long-press then drag an icon): keep the pause.
        val hold = (firstMoveAt - downAt).let { if (it >= LONG_PRESS_MS) it.coerceAtMost(MAX_MS / 2) else 0L }
        val move = (held - hold).coerceIn(MIN_MOVE_MS, MAX_MS / 2)
        return Command.Gesture(thin(points), holdMs = hold, moveMs = move)
    }

    private fun key(code: String): List<Command> {
        if (code in MODIFIERS) {
            mods.add(code)
            return when (code) {
                "MetaLeft", "MetaRight" -> listOf(Command.Global(Nav.HOME))
                else -> emptyList()
            }
        }
        val ctrl = mods.any { it.startsWith("Control") }
        val alt = mods.any { it.startsWith("Alt") }
        val shift = mods.any { it.startsWith("Shift") }
        if (ctrl) {
            return when (code) {
                "KeyV" -> clip?.let { listOf(Command.Paste(it)) } ?: emptyList()
                "KeyA" -> listOf(Command.SelectAll)
                else -> emptyList()
            }
        }
        if (alt) return if (code == "Tab") listOf(Command.Global(Nav.RECENTS)) else emptyList()
        return when (code) {
            "Escape", "BrowserBack" -> listOf(Command.Global(Nav.BACK))
            "BrowserHome" -> listOf(Command.Global(Nav.HOME))
            "ContextMenu" -> listOf(Command.Global(Nav.RECENTS))
            "F1" -> listOf(Command.Global(Nav.NOTIFICATIONS))
            "Backspace" -> listOf(Command.Backspace)
            "Delete" -> listOf(Command.DeleteForward)
            "Enter", "NumpadEnter" -> listOf(Command.Enter)
            "ArrowLeft" -> listOf(Command.MoveCursor(-1))
            "ArrowRight" -> listOf(Command.MoveCursor(1))
            else -> charFor(code, shift)?.let { listOf(Command.Text(it)) } ?: emptyList()
        }
    }

    companion object {
        const val TAP_MS = 50L
        const val LONG_PRESS_MS = 400L
        const val MIN_MOVE_MS = 100L

        /** GestureDescription.getMaxGestureDuration() */
        const val MAX_MS = 60_000L
        const val MAX_POINTS = 60

        /** Longest text one message types (agent/src/input.rs MAX_TEXT). */
        const val MAX_TEXT = 2000

        private val MODIFIERS = setOf("ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight")

        private const val DIGITS_SHIFTED = ")!@#$%^&*("
        private val PUNCT = mapOf(
            "Space" to (" " to " "), "Minus" to ("-" to "_"), "Equal" to ("=" to "+"),
            "BracketLeft" to ("[" to "{"), "BracketRight" to ("]" to "}"), "Backslash" to ("\\" to "|"),
            "Semicolon" to (";" to ":"), "Quote" to ("'" to "\""), "Backquote" to ("`" to "~"),
            "Comma" to ("," to "<"), "Period" to ("." to ">"), "Slash" to ("/" to "?"),
            "NumpadAdd" to ("+" to "+"), "NumpadSubtract" to ("-" to "-"), "NumpadMultiply" to ("*" to "*"),
            "NumpadDivide" to ("/" to "/"), "NumpadDecimal" to ("." to "."),
        )

        /** The character a US keyboard types for a KeyboardEvent.code. */
        fun charFor(code: String, shift: Boolean): String? = when {
            code.length == 4 && code.startsWith("Key") && code[3] in 'A'..'Z' -> if (shift) code.substring(3) else code.substring(3).lowercase()
            code.length == 6 && code.startsWith("Digit") && code[5].isDigit() -> if (shift) DIGITS_SHIFTED[code[5] - '0'].toString() else code.substring(5)
            code.length == 7 && code.startsWith("Numpad") && code[6].isDigit() -> code.substring(6)
            else -> PUNCT[code]?.let { if (shift) it.second else it.first }
        }

        /** At most [MAX_POINTS], keeping the ends. */
        fun thin(p: List<Pair<Float, Float>>): List<Pair<Float, Float>> {
            if (p.size <= MAX_POINTS) return p.toList()
            val step = (p.size - 1).toFloat() / (MAX_POINTS - 1)
            return (0 until MAX_POINTS).map { p[(it * step).roundToInt().coerceAtMost(p.size - 1)] }
        }

        /** A wheel turn as a swipe: start and end points, in screen pixels. */
        fun scrollSwipe(c: Command.Scroll, screenW: Int, screenH: Int): Pair<Pair<Float, Float>, Pair<Float, Float>> {
            // Wheel down = content moves up = finger moves up.
            val dy = (-c.dy * screenH * 0.08f).coerceIn(-screenH * 0.4f, screenH * 0.4f)
            val dx = (-c.dx * screenW * 0.08f).coerceIn(-screenW * 0.4f, screenW * 0.4f)
            // Start where the swipe fits on screen.
            val x0 = c.x.coerceIn(max(0f, -dx) + 1, screenW - 1f - max(0f, dx))
            val y0 = c.y.coerceIn(max(0f, -dy) + 1, screenH - 1f - max(0f, dy))
            return (x0 to y0) to (x0 + dx to y0 + dy)
        }

        fun isZero(c: Command.Scroll) = c.dx == 0 && c.dy == 0
    }
}

/** Edits to a text field's content, as the accessibility service applies them with ACTION_SET_TEXT. */
object TextEdit {
    /** New text and cursor position, or null if nothing changes. [start]/[end] < 0 mean "at the end". */
    fun apply(text: String, start: Int, end: Int, c: Command): Pair<String, Int>? {
        var s = if (start < 0 || start > text.length) text.length else start
        var e = if (end < 0 || end > text.length) s else end
        if (e < s) s = e.also { e = s }
        return when (c) {
            is Command.Text -> text.substring(0, s) + c.text + text.substring(e) to s + c.text.length
            is Command.Paste -> text.substring(0, s) + c.text + text.substring(e) to s + c.text.length
            Command.Backspace -> when {
                s != e -> text.substring(0, s) + text.substring(e) to s
                s == 0 -> null
                else -> {
                    // Don't split a surrogate pair (emoji).
                    val from = if (s >= 2 && Character.isLowSurrogate(text[s - 1]) && Character.isHighSurrogate(text[s - 2])) s - 2 else s - 1
                    text.substring(0, from) + text.substring(s) to from
                }
            }
            Command.DeleteForward -> when {
                s != e -> text.substring(0, s) + text.substring(e) to s
                s == text.length -> null
                else -> {
                    val to = if (s + 2 <= text.length && Character.isHighSurrogate(text[s]) && Character.isLowSurrogate(text[s + 1])) s + 2 else s + 1
                    text.substring(0, s) + text.substring(to) to s
                }
            }
            else -> null
        }
    }
}
