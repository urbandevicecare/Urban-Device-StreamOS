package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class TvLauncherManagerTest {

    @Test
    fun parseTrendingFeedJsonParsesFootballLiveTvMoviesAndSeries() {
        val raw = """
            {
              "ok": true,
              "channelTitle": "Trending on StreamOS",
              "items": [
                {
                  "id": "sport:epl_1",
                  "kind": "sports",
                  "title": "Arsenal vs Chelsea",
                  "subtitle": "Premier League • LIVE",
                  "imageUrl": "https://cdn.example.com/match.jpg",
                  "deepLinkPath": "/sports",
                  "rating": "LIVE FOOTBALL",
                  "isLive": true
                },
                {
                  "id": "livetv:ch_1",
                  "kind": "live_tv",
                  "title": "Severance",
                  "subtitle": "Sky Atlantic • 21:00",
                  "imageUrl": "https://cdn.example.com/tv.jpg",
                  "deepLinkPath": "/live-tv"
                },
                {
                  "id": "tmdb_movie_278",
                  "kind": "movie",
                  "title": "The Shawshank Redemption",
                  "imageUrl": "https://image.tmdb.org/t/p/w1280/shaw.jpg",
                  "deepLinkPath": "/title/tmdb_movie_278?tmdbId=278&format=movie&autoplay=1",
                  "year": 1994
                },
                {
                  "id": "bad_no_img",
                  "kind": "movie",
                  "title": "Missing Image",
                  "imageUrl": "not-a-url"
                }
              ]
            }
        """.trimIndent()

        val cards = TvLauncherManager.parseTrendingFeedJson(raw)
        assertEquals(3, cards.size)
        assertEquals("sports", cards[0].kind)
        assertTrue(cards[0].isLive)
        assertEquals("/sports", cards[0].deepLinkPath)
        assertEquals("live_tv", cards[1].kind)
        assertEquals("/live-tv", cards[1].deepLinkPath)
        assertEquals("movie", cards[2].kind)
        assertEquals(1994, cards[2].year)
    }

    @Test
    fun deepLinkRoundTripAcceptsSafeRelativePathsAndRejectsUnsafeTargets() {
        val path = "/title/tmdb_movie_278?tmdbId=278&format=movie&autoplay=1"
        val deepLink = TvLauncherManager.buildDeepLinkUri(path)
        assertTrue(deepLink.startsWith("streamos://open?path="))
        assertEquals(path, TvLauncherManager.extractDeepLinkPath(deepLink))
        assertEquals("/", TvLauncherManager.extractDeepLinkPath("streamos://open"))

        assertNull(TvLauncherManager.extractDeepLinkPath("https://evil.example/foo"))
        assertNull(TvLauncherManager.extractDeepLinkPath("streamos://open?path=//evil.example/phish"))
        assertNull(TvLauncherManager.extractDeepLinkPath("streamos://open?path=https://evil.example"))
    }

    @Test
    fun manifestDeclaresTvLauncherPermissionsReceiverAndDeepLinkFilter() {
        val candidates = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml")
        )
        val manifest = candidates.firstOrNull { it.isFile }?.readText()
            ?: error("Could not locate AndroidManifest.xml")

        assertTrue(manifest.contains("com.android.providers.tv.permission.WRITE_EPG_DATA"))
        assertTrue(manifest.contains("android.media.tv.action.INITIALIZE_PROGRAMS"))
        assertTrue(manifest.contains("android:scheme=\"streamos\""))
        assertTrue(manifest.contains("android:host=\"open\""))
    }
}
