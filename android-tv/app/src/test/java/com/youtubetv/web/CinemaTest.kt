package com.youtubetv.web

import org.junit.Assert.*
import org.junit.Test

class CinemaTest {
    @Test fun rewindAndSeekBounds() {
        assertEquals(0L, PlaybackPolicy.smartResume(3200))
        assertEquals(51000L, PlaybackPolicy.smartResume(56000))
        assertEquals(0, PlaybackPolicy.thumbnail(-1, 12))
        assertEquals(1, PlaybackPolicy.thumbnail(10000, 12))
        assertEquals(11, PlaybackPolicy.thumbnail(500000, 12))
    }
    @Test fun recoveryNeedsHeadroomAndRespectsSaver() {
        assertEquals(240, PlaybackPolicy.recover(240,44999,20000,8000000,480))
        assertEquals(240, PlaybackPolicy.recover(240,45000,8000,8000000,480))
        assertEquals(240, PlaybackPolicy.recover(240,45000,20000,8000000,240))
        assertEquals(240, PlaybackPolicy.recover(240,45000,20000,500000,480))
        assertEquals(480, PlaybackPolicy.recover(240,45000,20000,8000000,480))
        assertEquals(1080, PlaybackPolicy.recover(720,45000,20000,8000000,1080))
    }
    @Test fun countdownUsesPlaybackSpeed() {
        assertNull(PlaybackPolicy.countdown(15000,1f))
        assertEquals(8,PlaybackPolicy.countdown(15000,2f))
        assertNull(PlaybackPolicy.countdown(0,1f))
    }
}
