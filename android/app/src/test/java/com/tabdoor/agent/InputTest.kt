package com.tabdoor.agent

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InputTest {
    // A 1080x2400 phone captured at 864x1920 (scale 0.8).
    private val map = ScreenMap(864, 1920, 1080, 2400)
    private val input = InputInterpreter { map }
    private fun ev(s: String, t: Long = 0) = input.handle(Json.parseToJsonElement(s).jsonObject, t)

    @Test
    fun mapsVideoPixelsToScreen() {
        assertEquals(0f to 0f, map.toScreen(0, 0))
        assertEquals(1000f to 2000f, map.toScreen(800, 1600))
        assertEquals(1079f to 2399f, map.toScreen(5000, 5000))
        // Letterboxed: video 1000x1000 of a 1000x500 screen leaves 250 px bars top and bottom.
        assertEquals(500f to 0f, ScreenMap(1000, 1000, 1000, 500).toScreen(500, 100))
        assertEquals(500f to 250f, ScreenMap(1000, 1000, 1000, 500).toScreen(500, 500))
    }

    @Test
    fun clickIsATap() {
        ev("""{"t":"mm","x":400,"y":800}""")
        assertTrue(ev("""{"t":"md","b":0}""", 1000).isEmpty())
        val g = ev("""{"t":"mu","b":0}""", 1080).single() as Command.Gesture
        assertEquals(listOf(500f to 1000f), g.points)
        assertEquals(80L, g.holdMs)
        assertEquals(0L, g.moveMs)
    }

    @Test
    fun heldClickIsALongPress() {
        ev("""{"t":"mm","x":400,"y":800}""")
        ev("""{"t":"md","b":0}""", 0)
        ev("""{"t":"mm","x":401,"y":801}""", 300) // within touch slop
        val g = ev("""{"t":"mu","b":0}""", 900).single() as Command.Gesture
        assertEquals(1, g.points.size)
        assertEquals(900L, g.holdMs)
    }

    @Test
    fun dragIsASwipeAndHoldThenDragKeepsThePause() {
        ev("""{"t":"mm","x":400,"y":1600}""")
        ev("""{"t":"md","b":0}""", 0)
        ev("""{"t":"mm","x":400,"y":1200}""", 100)
        ev("""{"t":"mm","x":400,"y":400}""", 200)
        val swipe = ev("""{"t":"mu","b":0}""", 250).single() as Command.Gesture
        assertEquals(listOf(500f to 2000f, 500f to 1500f, 500f to 500f), swipe.points)
        assertEquals(0L, swipe.holdMs)
        assertEquals(250L, swipe.moveMs)

        ev("""{"t":"md","b":0}""", 1000)
        ev("""{"t":"mm","x":200,"y":400}""", 1700)
        val drag = ev("""{"t":"mu","b":0}""", 2000).single() as Command.Gesture
        assertEquals(700L, drag.holdMs)
        assertEquals(300L, drag.moveMs)
    }

    @Test
    fun buttonsAndKeysNavigate() {
        assertEquals(listOf(Command.Global(Nav.BACK)), ev("""{"t":"md","b":2}"""))
        assertEquals(listOf(Command.Global(Nav.HOME)), ev("""{"t":"md","b":1}"""))
        assertEquals(listOf(Command.Global(Nav.BACK)), ev("""{"t":"kd","code":"Escape"}"""))
        ev("""{"t":"ku","code":"Escape"}""")
        assertEquals(listOf(Command.Global(Nav.HOME)), ev("""{"t":"kd","code":"MetaLeft"}"""))
        ev("""{"t":"ku","code":"MetaLeft"}""")
        ev("""{"t":"kd","code":"AltLeft"}""")
        assertEquals(listOf(Command.Global(Nav.RECENTS)), ev("""{"t":"kd","code":"Tab"}"""))
    }

    @Test
    fun typing() {
        assertEquals(listOf(Command.Text("a")), ev("""{"t":"kd","code":"KeyA"}"""))
        ev("""{"t":"kd","code":"ShiftLeft"}""")
        assertEquals(listOf(Command.Text("A")), ev("""{"t":"kd","code":"KeyA"}"""))
        assertEquals(listOf(Command.Text("@")), ev("""{"t":"kd","code":"Digit2"}"""))
        ev("""{"t":"ku","code":"ShiftLeft"}""")
        assertEquals(listOf(Command.Text("2")), ev("""{"t":"kd","code":"Digit2"}"""))
        assertEquals(listOf(Command.Text(" ")), ev("""{"t":"kd","code":"Space"}"""))
        assertEquals(listOf(Command.Backspace), ev("""{"t":"kd","code":"Backspace"}"""))
        assertEquals(listOf(Command.Enter), ev("""{"t":"kd","code":"Enter"}"""))
        assertTrue(ev("""{"t":"kd","code":"F5"}""").isEmpty())
        assertEquals(listOf(Command.Text("你好 ok")), ev(buildJsonObject { put("t", "text"); put("s", "你好 ok") }.toString()))
        assertEquals(2000, (ev(buildJsonObject { put("t", "text"); put("s", "x".repeat(5000)) }.toString()).single() as Command.Text).text.length)
        // The web client types other characters as clip + Ctrl+V (softkeys.ts).
        assertEquals(listOf(Command.SetClipboard("你好")), ev(buildJsonObject { put("t", "clip"); put("text", "你好") }.toString()))
        ev("""{"t":"kd","code":"ControlLeft"}""")
        assertEquals(listOf(Command.Paste("你好")), ev("""{"t":"kd","code":"KeyV"}"""))
        ev("""{"t":"ku","code":"KeyV"}""")
        ev("""{"t":"ku","code":"ControlLeft"}""")
        assertEquals(listOf(Command.Cancel), ev("""{"t":"reset"}"""))
    }

    @Test
    fun wheelBecomesASwipeThatFits() {
        ev("""{"t":"mm","x":432,"y":1900}""")
        val s = ev("""{"t":"wh","dx":0,"dy":2}""").single() as Command.Scroll
        val (a, b) = InputInterpreter.scrollSwipe(s, 1080, 2400)
        assertTrue("finger moves up to scroll down", b.second < a.second)
        assertTrue(b.second >= 0f && a.second <= 2399f)
        assertEquals(384f, a.second - b.second, 0.5f)
    }

    @Test
    fun textEdits() {
        assertEquals("abXc" to 3, TextEdit.apply("abc", 2, 2, Command.Text("X")))
        assertEquals("aXc" to 2, TextEdit.apply("abc", 1, 2, Command.Text("X")))
        assertEquals("abcX" to 4, TextEdit.apply("abc", -1, -1, Command.Text("X")))
        assertEquals("ac" to 1, TextEdit.apply("abc", 2, 2, Command.Backspace))
        assertNull(TextEdit.apply("abc", 0, 0, Command.Backspace))
        assertEquals("a" to 1, TextEdit.apply("a😀", 3, 3, Command.Backspace))
        assertEquals("ac" to 1, TextEdit.apply("abc", 1, 1, Command.DeleteForward))
        assertEquals("ac" to 1, TextEdit.apply("abc", 2, 1, Command.DeleteForward))
        assertNull(TextEdit.apply("abc", 3, 3, Command.DeleteForward))
    }

    @Test
    fun sdpPrefersH264() {
        val sdp = listOf(
            "v=0", "m=video 9 UDP/TLS/RTP/SAVPF 96 97 102 103 35", "a=mid:0",
            "a=rtpmap:96 VP8/90000", "a=rtpmap:97 rtx/90000", "a=fmtp:97 apt=96",
            "a=rtpmap:102 H264/90000", "a=rtpmap:103 rtx/90000", "a=fmtp:103 apt=102", "a=rtpmap:35 AV1/90000",
            "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:1", "",
        ).joinToString("\r\n")
        val out = Sdp.preferCodec(sdp, "H264")
        assertTrue(out.contains("m=video 9 UDP/TLS/RTP/SAVPF 102 103 96 97 35\r\n"))
        assertEquals(sdp.length, out.length)
        assertEquals(listOf("0", "1"), Sdp.mids(out))
        assertEquals(sdp, Sdp.preferCodec(sdp, "H265"))
    }

    @Test
    fun captureSizeAndFileRefusal() {
        assertEquals(1072 to 2400, Sdp.captureSize(1080, 2400, 4000))
        assertEquals(864 to 1920, Sdp.captureSize(1080, 2400, 1920))
        assertEquals(1920 to 864, Sdp.captureSize(2400, 1080, 1920))
        val r = Sdp.fileRefusal(Json.parseToJsonElement("""{"t":"put","id":7,"name":"a"}""").jsonObject)!!
        assertEquals("""{"t":"put-err","id":7,"error":"file transfer isn't supported on Android"}""", r.toString())
        assertNull(Sdp.fileRefusal(Json.parseToJsonElement("""{"t":"chunk"}""").jsonObject))
    }
}
