package com.urbandevice.streamos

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
    fun blocksKnownEmbedAdPaths() {
        assertTrue(AdBlockEngine.isBlockedAdUrl("imasdk.googleapis.com", "/js/sdkloader/ima3.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("i.doodcdn.io", "/ads/ad.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("rokavitynagejy.com", "/api/v1/direct/123"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("mxdrop.click", "/xads.js"))
        assertTrue(AdBlockEngine.isBlockedAdUrl("player.example.com", "/api/stats/ads"))
    }

    @Test
    fun allowsCoreMediaAuthAndApiRoutes() {
        assertFalse(AdBlockEngine.isBlockedAdUrl("rr1---sn-abc.googlevideo.com", "/videoplayback"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("accounts.google.com", "/ServiceLogin"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("oauth2.googleapis.com", "/token"))
        assertFalse(AdBlockEngine.isBlockedAdUrl("streamos.urbandevicecare.co.uk", "/live-tv"))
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
