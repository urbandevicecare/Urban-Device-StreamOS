package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackPolicyTest {
    @Test fun queueOnlyContinuesWithinOneSeriesAndSeason() {
        val first = PlaybackPolicy.Episode("one", "show", 1, 1)
        val second = first.copy(id = "two", number = 2)
        val unrelated = listOf(second.copy(series = "other"), second.copy(season = 2), second.copy(number = 3))
        assertEquals(null, PlaybackPolicy.next(first, unrelated))
        assertEquals(second, PlaybackPolicy.next(first, unrelated + second))
        assertEquals(null, PlaybackPolicy.next(first, listOf(second, second.copy(id = "duplicate"))))
        assertEquals(null, PlaybackPolicy.next(first.copy(series = ""), listOf(second.copy(series = ""))))
    }

    @Test fun slowNetworkDropsOnlyOneLevelAtATime() {
        assertEquals(480, PlaybackPolicy.lowerQuality(480, 1, 3499))
        assertEquals(240, PlaybackPolicy.lowerQuality(480, 1, 3500))
        assertEquals(480, PlaybackPolicy.lowerQuality(1080, 2, 1200))
        assertEquals(240, PlaybackPolicy.lowerQuality(240, 5, 9000))
    }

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
