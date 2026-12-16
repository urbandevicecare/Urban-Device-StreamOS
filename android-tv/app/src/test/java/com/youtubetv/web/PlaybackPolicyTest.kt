package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackPolicyTest {
    @Test fun resumeSkipsIntrosAndFinalSeconds() {
        assertEquals(0L, PlaybackPolicy.resume(3000, 80000))
        assertEquals(6000L, PlaybackPolicy.resume(6000, 80000))
        assertEquals(0L, PlaybackPolicy.resume(78000, 80000))
        assertEquals(0L, PlaybackPolicy.resume(50000, -1))
    }

    @Test fun repeatedSeekStaysWithinTitle() {
        assertEquals(0L, PlaybackPolicy.seek(5000, -1, 20000))
        assertEquals(19000L, PlaybackPolicy.seek(13000, 1, 20000))
        assertEquals(16000L, PlaybackPolicy.seek(6000, 1, 20000))
    }

    @Test fun autoQualityRespondsToDecoderPressure() {
        assertEquals(1080, PlaybackPolicy.ceiling(1080, 1080, 3))
        assertEquals(720, PlaybackPolicy.ceiling(1080, 1080, 25))
        assertEquals(540, PlaybackPolicy.ceiling(720, 720, 30))
        assertEquals(360, PlaybackPolicy.ceiling(360, 720, 50))
    }

    @Test fun qualityLeavesAdaptiveStreamsUntouched() {
        assertEquals("dw.m3u8", PlaybackPolicy.resolution("dw.m3u8", 240))
        assertEquals("a.1080p.vp9.webm", PlaybackPolicy.resolution("a.480p.vp9.webm", 1080))
        assertEquals("a.480p.vp9.webm", PlaybackPolicy.resolution("a.480p.vp9.webm", 720))
    }
}
