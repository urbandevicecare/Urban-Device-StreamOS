package com.urbandevice.streamos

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

    @Test
    fun detectsStreamOsHubUrlsAcrossRedirectsAndLanHosts() {
        assertTrue(
            MainActivity.isStreamOsHubUrl(
                "https://streamos.urbandevicecare.co.uk/live-tv",
                "http://192.168.1.2:8787"
            )
        )
        assertTrue(
            MainActivity.isStreamOsHubUrl(
                "https://www.example-stream.tv/live-tv",
                "https://example-stream.tv"
            )
        )
        assertTrue(
            MainActivity.isStreamOsHubUrl(
                "http://192.168.0.44:8787/live-tv",
                "http://192.168.1.2:8787"
            )
        )
        assertTrue(
            MainActivity.isStreamOsHubUrl(
                "http://10.0.2.2:8787/",
                "http://10.0.2.2:8787"
            )
        )
        assertFalse(
            MainActivity.isStreamOsHubUrl(
                "https://accounts.google.com/signin",
                "https://streamos.urbandevicecare.co.uk"
            )
        )
    }
}
