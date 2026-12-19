package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class TvLauncherManagerTest {

    @Test
    fun parseLauncherFeedJsonParsesOnTvFootballWatchNextTrendingAndMyList() {
        val raw = """
            {
              "ok": true,
              "channelTitle": "On TV & Football • Live, Upcoming & Replays",
              "items": [
                {
                  "id": "sport:epl_1",
                  "kind": "sports",
                  "title": "Arsenal vs Chelsea",
                  "subtitle": "Premier League • LIVE",
                  "imageUrl": "https://cdn.example.com/match.jpg",
                  "deepLinkPath": "/sports?autoplay=1&fixtureId=epl_1",
                  "rating": "LIVE FOOTBALL",
                  "isLive": true
                },
                {
                  "id": "livetv:ch_1",
                  "kind": "live_tv",
                  "title": "Severance",
                  "subtitle": "Sky Atlantic • 21:00",
                  "imageUrl": "https://cdn.example.com/tv.jpg",
                  "deepLinkPath": "/live-tv?autoplay=1&channelId=ch_1"
                },
                {
                  "id": "bad_no_img",
                  "kind": "movie",
                  "title": "Missing Image",
                  "imageUrl": "not-a-url"
                }
              ],
              "watchNextTrending": [
                {
                  "id": "tmdb_movie_278",
                  "kind": "movie",
                  "title": "The Shawshank Redemption",
                  "imageUrl": "https://image.tmdb.org/t/p/w1280/shaw.jpg",
                  "deepLinkPath": "/title/tmdb_movie_278?tmdbId=278&format=movie&autoplay=1",
                  "year": 1994
                }
              ],
              "watchNextMyList": [
                {
                  "id": "tmdb_series_1399",
                  "kind": "series",
                  "title": "Game of Thrones",
                  "imageUrl": "https://image.tmdb.org/t/p/w1280/got.jpg",
                  "deepLinkPath": "/title/tmdb_series_1399?tmdbId=1399&format=series&autoplay=1",
                  "year": 2011
                }
              ]
            }
        """.trimIndent()

        val payload = TvLauncherManager.parseLauncherFeedJson(raw)
        assertEquals("On TV & Football • Live, Upcoming & Replays", payload.channelTitle)
        assertEquals(2, payload.previewItems.size)
        assertEquals("sports", payload.previewItems[0].kind)
        assertTrue(payload.previewItems[0].isLive)
        assertEquals("/sports?autoplay=1&fixtureId=epl_1", payload.previewItems[0].deepLinkPath)
        assertEquals("live_tv", payload.previewItems[1].kind)
        assertEquals(1, payload.watchNextTrending.size)
        assertEquals("tmdb_movie_278", payload.watchNextTrending[0].id)
        assertEquals(1, payload.watchNextMyList.size)
        assertEquals("tmdb_series_1399", payload.watchNextMyList[0].id)
    }

    @Test
    fun filterVisibleCardsHidesDismissedWatchedAndExpiredItems() {
        val nowMs = 1_700_000_000_000L
        val cards = listOf(
            TvLauncherManager.LauncherCard("a", "movie", "A", "", "", "https://i/a.jpg", "/", 2024, "", false),
            TvLauncherManager.LauncherCard("b", "series", "B", "", "", "https://i/b.jpg", "/", 2024, "", false),
            TvLauncherManager.LauncherCard("c", "sports", "C", "", "", "https://i/c.jpg", "/", 2024, "", true, startTimeMs = nowMs - 60_000L, endTimeMs = nowMs + 60_000L),
            TvLauncherManager.LauncherCard("d", "live_tv", "D", "", "", "https://i/d.jpg", "/", 2024, "", false, startTimeMs = nowMs - 3_600_000L, endTimeMs = nowMs - 1_000L),
            TvLauncherManager.LauncherCard("e", "movie", "E", "", "", "https://i/e.jpg", "/", 2024, "", false, startTimeMs = 0L, endTimeMs = 0L)
        )
        val filtered = TvLauncherManager.filterVisibleCards(
            cards,
            dismissedIds = setOf("b"),
            watchedIds = setOf("a"),
            nowMs = nowMs
        )
        assertEquals(listOf("c", "e"), filtered.map { it.id })
    }

    @Test
    fun deepLinkRoundTripAcceptsOpenAndPlayHostsAndRejectsUnsafeTargets() {
        val path = "/title/tmdb_movie_278?tmdbId=278&format=movie&autoplay=1"
        val deepLink = TvLauncherManager.buildDeepLinkUri(path)
        assertTrue(deepLink.startsWith("streamos://open?path="))
        assertEquals(path, TvLauncherManager.extractDeepLinkPath(deepLink))
        assertEquals(path, TvLauncherManager.extractDeepLinkPath(deepLink.replace("streamos://open", "streamos://play")))
        assertEquals("/", TvLauncherManager.extractDeepLinkPath("streamos://open"))

        assertNull(TvLauncherManager.extractDeepLinkPath("https://evil.example/foo"))
        assertNull(TvLauncherManager.extractDeepLinkPath("streamos://open?path=//evil.example/phish"))
        assertNull(TvLauncherManager.extractDeepLinkPath("streamos://open?path=https://evil.example"))
    }

    @Test
    fun manifestDeclaresTvLauncherPermissionsRemovalBroadcastsAndDeepLinkHosts() {
        val candidates = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml")
        )
        val manifest = candidates.firstOrNull { it.isFile }?.readText()
            ?: error("Could not locate AndroidManifest.xml")

        assertTrue(manifest.contains("com.android.providers.tv.permission.WRITE_EPG_DATA"))
        assertTrue(manifest.contains("android.permission.RECEIVE_BOOT_COMPLETED"))
        assertTrue(manifest.contains("android.media.tv.action.INITIALIZE_PROGRAMS"))
        assertTrue(manifest.contains("android.media.tv.action.PREVIEW_PROGRAM_BROWSABLE_DISABLED"))
        assertTrue(manifest.contains("android.media.tv.action.WATCH_NEXT_PROGRAM_BROWSABLE_DISABLED"))
        assertTrue(manifest.contains("android.media.tv.action.PREVIEW_PROGRAM_ADDED_TO_WATCH_NEXT"))
        assertTrue(manifest.contains("android.intent.action.BOOT_COMPLETED"))
        assertTrue(manifest.contains("android:scheme=\"streamos\""))
        assertTrue(manifest.contains("android:host=\"open\""))
        assertTrue(manifest.contains("android:host=\"play\""))
    }
}
