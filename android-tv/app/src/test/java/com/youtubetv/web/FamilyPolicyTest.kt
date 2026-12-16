package com.youtubetv.web

import org.junit.Assert.*
import org.junit.Test

class FamilyPolicyTest {
    @Test fun allCeilings() {
        for ((limit,cap) in FamilyPolicy.grades.withIndex())
            for ((i,rating) in FamilyPolicy.grades.withIndex()) {
                assertEquals(i<=limit,FamilyPolicy.visible(rating,cap,false))
                assertTrue(FamilyPolicy.visible(rating,cap,true))
            }
    }
    @Test fun unknownsAreNeverExceptions() {
        for (unknown in listOf("NR","PG-13","","unverified","PG ")) {
            assertFalse(FamilyPolicy.visible(unknown,"18",true))
            assertFalse(FamilyPolicy.visible(unknown,"GE",false))
        }
    }
    @Test fun quietHoursWrap() {
        for (hour in 0..23) {
            assertEquals(hour>=20 || hour<7,FamilyPolicy.bedtime(hour,20,7))
            assertEquals(hour in 8..15,FamilyPolicy.bedtime(hour,8,16))
            assertFalse(FamilyPolicy.bedtime(hour,-1,7))
        }
    }
    @Test fun viewingBudget() {
        assertFalse(FamilyPolicy.expired(0,99999999))
        assertFalse(FamilyPolicy.expired(15,899999))
        assertTrue(FamilyPolicy.expired(15,900000))
    }
}
