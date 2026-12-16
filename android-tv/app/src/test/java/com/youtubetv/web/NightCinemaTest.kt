package com.youtubetv.web

import org.junit.Assert.*
import org.junit.Test

class NightCinemaTest {
    @Test fun deadlines() {
        assertEquals(0L,NightCinema.deadline(900,0))
        for (minutes in listOf(15,30,45,60))
            assertEquals(900L+60000L*minutes,NightCinema.deadline(900,minutes))
    }
    @Test fun timerAlsoFadesWithoutDuration() {
        assertEquals(1f,NightCinema.gain(0,20000,null,1f))
        assertEquals(.5f,NightCinema.gain(12500,20000,null,1f))
        assertEquals(0f,NightCinema.gain(20001,20000,null,1f))
    }
    @Test fun firstBoundaryWinsAtActualSpeed() {
        assertEquals(.5f,NightCinema.gain(0,90000,15000,2f))
        assertEquals(.5f,NightCinema.gain(0,7500,50000,.5f))
        assertEquals(0f,NightCinema.gain(0,0,0,1f))
        assertEquals(1f,NightCinema.gain(0,0,null,1f))
    }
    @Test fun optionalRewindDoesNotStackWithSmartResume() {
        assertEquals(0L,NightCinema.resume(20000,true))
        assertEquals(30000L,NightCinema.resume(60000,true))
        assertEquals(55000L,NightCinema.resume(60000,false))
    }
}
