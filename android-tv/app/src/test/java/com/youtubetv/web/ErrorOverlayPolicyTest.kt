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

    @Test
    fun detectsYouTubeAndStreamOsHubUrlsAcrossRedirectsAndLanHosts() {
        assertTrue(MainActivity.isYouTubeHostUrl("https://www.youtube.com/tv#/watch?v=123"))
        assertTrue(MainActivity.isYouTubeHostUrl("https://youtube.com/tv"))
        assertTrue(MainActivity.isYouTubeHostUrl("https://music.youtube.com/"))
        assertTrue(MainActivity.isYouTubeHostUrl("https://youtu.be/123"))
        assertFalse(MainActivity.isYouTubeHostUrl("https://streamos.urbandevicecare.co.uk/live-tv"))

        assertTrue(MainActivity.isYouTubeMusicUrl("https://music.youtube.com/"))
        assertTrue(MainActivity.isYouTubeMusicUrl("https://music.youtube.com/watch?v=abc"))
        assertFalse(MainActivity.isYouTubeMusicUrl("https://www.youtube.com/tv"))
        assertTrue(MainActivity.isYouTubeTvUrl("https://www.youtube.com/tv"))
        assertFalse(MainActivity.isYouTubeTvUrl("https://music.youtube.com/"))

        // Production Cloudflare domain recognized even when configured URL is default LAN or parent/www domain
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
        // Any private LAN IP on StreamOS dev/preview ports 8787 or 5173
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

        // Never classify YouTube or OAuth identity hosts as StreamOS hub
        assertFalse(
            MainActivity.isStreamOsHubUrl(
                "https://www.youtube.com/tv",
                "https://streamos.urbandevicecare.co.uk"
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
