package com.youtubetv.web

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ErrorOverlayPolicyTest {

    @Test
    fun ignoresSuccessAndRedirectHttpStatuses() {
        assertFalse(MainActivity.shouldShowErrorForHttpStatus(0))
        assertFalse(MainActivity.shouldShowErrorForHttpStatus(200))
        assertFalse(MainActivity.shouldShowErrorForHttpStatus(302))
        assertFalse(MainActivity.shouldShowErrorForHttpStatus(399))
    }

    @Test
    fun triggersErrorOverlayForClientAndServerErrors() {
        assertTrue(MainActivity.shouldShowErrorForHttpStatus(400))
        assertTrue(MainActivity.shouldShowErrorForHttpStatus(404))
        assertTrue(MainActivity.shouldShowErrorForHttpStatus(500))
        assertTrue(MainActivity.shouldShowErrorForHttpStatus(502))
        assertTrue(MainActivity.shouldShowErrorForHttpStatus(503))
    }
}
