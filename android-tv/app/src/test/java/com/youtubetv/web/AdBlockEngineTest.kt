package com.youtubetv.web

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AdBlockEngineTest {

    @Test
    fun blocksKnownAdHosts() {
        assertTrue(AdBlockEngine.isBlockedAdUrl("googleads.g.doubleclick.net", "/pagead/id"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("static.doubleclick.net", "/instream/ad_status.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("pagead2.googlesyndication.com", "/pagead/js/adsbygoogle.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("adservice.google.com", "/adsid/integrator.js"))
    }

    @Test
    fun blocksKnownAdPathsOnYouTube() {
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/api/stats/ads"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/api/stats/playback/ad"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/pagead/adview"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/ptracking"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.youtube-nocookie.com", "/api/stats/ads"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.youtube-nocookie.com", "/youtubei/v1/player/ad_break"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("imasdk.googleapis.com", "/js/sdkloader/ima3.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("i.doodcdn.io", "/ads/ad.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("rokavitynagejy.com", "/api/v1/direct/123"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("mxdrop.click", "/xads.js"))
    }

    @Test
    fun allowsCoreMediaAuthAndApiRoutes() {
        assertFalse(AdBlockEngine.isBlockedAdUrl("rr1---sn-abc.googlevideo.com", "/videoplayback"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("i.ytimg.com", "/vi/abc/hqdefault.jpg"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("accounts.google.com", "/ServiceLogin"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("oauth2.googleapis.com", "/token"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/youtubei/v1/player"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/youtubei/v1/browse"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("www.youtube.com", "/tv"))
    }

    @Test
    fun blocksPopunderVastAndExternalAdSchemes() {
        assertTrue(AdBlockEngine.isBlockedAdUrl("cdn.popads.net", "/pop.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("syndication.exoclick.com", "/splash.php"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("www.topcreativeformat.com", "/afr.php"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("player.example.com", "/assets/popunder/v1.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("player.example.com", "/ads/vast.xml"))
        assertTrue(AdBlockEngine.isBlockedNavigationScheme("intent"))
        assertTrue(AdBlockEngine.isBlockedNavigationScheme("market"))
        assertFalse(AdBlockEngine.isBlockedNavigationScheme("https"))
        assertFalse(AdBlockEngine.isBlockedNavigationScheme("http"))
    }

    @Test
    fun handlesEmptyAndCaseInsensitiveInputs() {
        assertFalse(AdBlockEngine.isBlockedAdUrl("", ""))
        assertTrue(AdBlockEngine.isBlockedAdUrl("DOUBLECLICK.NET", "/PageAd/id"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("GOOGLEVIDEO.COM", "/pagead/not-blocked-whitelist"))
    }
}
