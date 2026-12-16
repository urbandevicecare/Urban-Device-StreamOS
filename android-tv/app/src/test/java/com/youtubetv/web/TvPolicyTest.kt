package com.youtubetv.web

import org.junit.Assert.*
import org.junit.Test

class TvPolicyTest {
    @Test fun preserveSpace() {
        val mb=TvPolicy.MB
        assertEquals(0L,TvPolicy.cacheLimit(100*mb))
        assertEquals(50*mb,TvPolicy.cacheLimit(756*mb))
        assertEquals(96*mb,TvPolicy.cacheLimit(5000*mb))
    }
    @Test fun channelWrapsOnlyWithAlternatives() {
        assertNull(TvPolicy.channel(0,1,1))
        assertEquals(0,TvPolicy.channel(2,1,3))
        assertEquals(2,TvPolicy.channel(0,-1,3))
    }
    @Test fun reconnectsAreBounded() {
        assertEquals(1500L,TvPolicy.retryDelay(0))
        assertNull(TvPolicy.retryDelay(5))
        assertEquals(500000L,TvPolicy.delayUs(1000))
        assertEquals("480p",TvPolicy.tier(3.5))
    }
}
