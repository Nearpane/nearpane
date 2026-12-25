package com.rdesk.agent

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QualityTest {
    private fun view(s: String) = ViewPref.parse(Json.parseToJsonElement(s).jsonObject)
    private val dash = StreamOpts(fps = 30, bitrateKbps = 4000)

    @Test
    fun viewerPreferences() {
        assertEquals(dash, view("""{"t":"view","picture":"balanced","fps":null}""").apply(dash))
        assertEquals(StreamOpts(15, 4000), view("""{"t":"view","picture":"sharp"}""").apply(dash))
        assertEquals(StreamOpts(30, 2400), view("""{"t":"view","picture":"smooth"}""").apply(dash))
        // A chosen frame rate wins, within 5..60.
        assertEquals(StreamOpts(60, 4000), view("""{"t":"view","picture":"sharp","fps":60}""").apply(dash))
        assertEquals(StreamOpts(5, 4000), view("""{"t":"view","fps":1}""").apply(dash))
        assertEquals(StreamOpts(60, 4000), view("""{"t":"view","fps":500}""").apply(dash))
        assertEquals("balanced", view("""{"t":"view","picture":"weird"}""").picture)
        assertEquals(300, view("""{"t":"view","picture":"smooth"}""").apply(StreamOpts(30, 300)).bitrateKbps)
    }

    @Test
    fun lossOnlyOverEnoughPackets() {
        val m = LossMeter()
        assertEquals(0.0, m.update(1000, 10), 0.0)
        // 3 packets, 1 lost: not judged yet.
        assertEquals(0.0, m.update(1003, 11), 0.0)
        assertEquals(0.1, m.update(1100, 20), 1e-9)
        // Too few again: the last judgement stands, and these count in the next.
        assertEquals(0.1, m.update(1110, 30), 1e-9)
        assertEquals(0.1, m.update(1200, 30), 1e-9)
        assertEquals(0.0, m.update(1300, 30), 1e-9)
    }

    @Test
    fun framesKeepFlowingWhileViewed() {
        val p = RepeatPolicy { 30 }
        // Just after a change: every 33 ms.
        assertEquals(false, p.due(nowMs = 1020, lastNewMs = 1000, lastSentMs = 1000))
        assertEquals(true, p.due(nowMs = 1034, lastNewMs = 1000, lastSentMs = 1000))
        // Still for over a second: once a second.
        assertEquals(false, p.due(nowMs = 2500, lastNewMs = 1000, lastSentMs = 2000))
        assertEquals(true, p.due(nowMs = 3000, lastNewMs = 1000, lastSentMs = 2000))
    }

    @Test
    fun rateAndCodec() {
        assertEquals("""{"t":"rate","kbps":2500,"loss":12.3,"rttMs":41,"queueMs":null,"fast":false}""", rateMessage(2500, 0.1234, 40.6).toString())
        assertEquals("""{"t":"rate","kbps":300,"loss":0.0,"rttMs":null,"queueMs":null,"fast":false}""", rateMessage(300, 0.0, null).toString())
        val answer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102 96\r\na=rtpmap:96 VP8/90000\r\na=rtpmap:102 H264/90000\r\n"
        assertEquals("H264", answerCodec(answer))
        assertNull(answerCodec("v=0\r\n"))
    }
}
