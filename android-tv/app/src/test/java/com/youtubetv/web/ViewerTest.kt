package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Test

class ViewerTest {
    @Test fun originalKeysAndSeparateHistory() {
        val viewers = (0..4).map { Viewer(it) }
        assertEquals("library-progress", viewers.first().progress)
        assertEquals("lastPlayed", viewers.first().lastPlayed)
        assertEquals(15, viewers.flatMap { listOf(it.progress,it.lastPlayed,it.watched) }.distinct().size)
    }

    @Test(expected = IllegalArgumentException::class)
    fun invalidSlot() { Viewer(5) }

    @Test fun excludesPausesBufferingAndRepeatedStops() {
        val clock = WatchClock()
        assertEquals(0L,clock.sample(100,true))
        assertEquals(250L,clock.sample(350,true))
        assertEquals(50L,clock.sample(400,false))
        assertEquals(0L,clock.sample(600,false))
        assertEquals(0L,clock.sample(900,true))
        assertEquals(40L,clock.sample(940,false))
    }
}
