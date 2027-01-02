package com.urbandevice.streamos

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
                  "homeLogo": "https://cdn.example.com/ars.png",
                  "awayLogo": "https://cdn.example.com/che.png",
                  "competitionLogo": "https://cdn.example.com/epl.png",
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
                  "channelLogo": "https://cdn.example.com/sky.png",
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
        assertEquals("https://cdn.example.com/ars.png", payload.previewItems[0].homeLogo)
        assertEquals("https://cdn.example.com/che.png", payload.previewItems[0].awayLogo)
        assertEquals("https://cdn.example.com/epl.png", payload.previewItems[0].competitionLogo)
        assertEquals("live_tv", payload.previewItems[1].kind)
        assertEquals("https://cdn.example.com/sky.png", payload.previewItems[1].channelLogo)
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
        assertTrue(manifest.contains("android:name=\".TvLauncherCardProvider\""))
        assertTrue(manifest.contains("android:authorities=\"\${applicationId}.tvcardprovider\""))
        assertTrue(manifest.contains("android:exported=\"true\""))
    }

    @Test
    fun parseLauncherFeedJsonAcceptsPosterUrlFallbackAndUpgradesToHd() {
        val raw = """
            {
              "ok": true,
              "items": [
                {
                  "id": "mv_1",
                  "kind": "movie",
                  "title": "Dune",
                  "posterUrl": "https://image.tmdb.org/t/p/w500/dune.jpg",
                  "deepLinkPath": "/title/mv_1"
                }
              ],
              "watchNextTrending": [],
              "watchNextMyList": []
            }
        """.trimIndent()
        val payload = TvLauncherManager.parseLauncherFeedJson(raw)
        assertEquals(1, payload.previewItems.size)
        assertEquals("https://image.tmdb.org/t/p/w1280/dune.jpg", payload.previewItems[0].imageUrl)
    }

    @Test
    fun cardRendererUpgradesArtworkUrlsClassifiesLayoutAndDedupsOverlayCopy() {
        assertEquals(
            "https://image.tmdb.org/t/p/w1280/abc.jpg",
            TvLauncherCardRenderer.upgradeToHdArtworkUrl("https://image.tmdb.org/t/p/w342/abc.jpg")
        )
        assertEquals(
            "https://i.ytimg.com/vi/dQw4w9WgXcQ/hq720.jpg",
            TvLauncherCardRenderer.upgradeToHdArtworkUrl("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")
        )
        assertEquals(
            "https://streamos.urbandevicecare.co.uk/static/football-poster.jpg",
            TvLauncherCardRenderer.upgradeToHdArtworkUrl("/static/football-poster.jpg")
        )

        assertEquals(
            TvLauncherCardRenderer.ArtworkLayoutMode.LANDSCAPE_BLEED,
            TvLauncherCardRenderer.classifyArtworkLayout(1280, 720, "movie")
        )
        assertEquals(
            TvLauncherCardRenderer.ArtworkLayoutMode.LANDSCAPE_BLEED,
            TvLauncherCardRenderer.classifyArtworkLayout(500, 750, "movie")
        )
        assertEquals(
            TvLauncherCardRenderer.ArtworkLayoutMode.LANDSCAPE_BLEED,
            TvLauncherCardRenderer.classifyArtworkLayout(400, 400, "sports")
        )
        assertEquals(
            TvLauncherCardRenderer.ArtworkLayoutMode.CONTAINED_BADGE,
            TvLauncherCardRenderer.classifyArtworkLayout(320, 320, "live_tv")
        )
        assertEquals(
            TvLauncherCardRenderer.ArtworkLayoutMode.CONTAINED_BADGE,
            TvLauncherCardRenderer.classifyArtworkLayout(0, 0, "live_tv")
        )
        val footballAsset = listOf(
            File("src/main/assets/football-poster.jpg"),
            File("app/src/main/assets/football-poster.jpg")
        ).firstOrNull { it.isFile }
        assertTrue("Expected bundled football-poster.jpg asset for sports cards", footballAsset != null)

        val liveCopy = TvLauncherCardRenderer.buildCardOverlayCopy(
            title = "Arsenal vs Chelsea",
            subtitle = "Premier League • LIVE",
            description = "Premier League • LIVE",
            kind = "sports",
            rating = "HD",
            year = 2026,
            isLive = true
        )
        assertEquals("LIVE FOOTBALL", liveCopy.badgeText)
        assertEquals("", liveCopy.synopsisLine)
        assertEquals("Premier League • LIVE • 2026", liveCopy.metaLine)

        val cwCopy = TvLauncherCardRenderer.buildCardOverlayCopy(
            title = "Severance",
            subtitle = "Sci-Fi • Thriller",
            description = "Mark leads a team of office workers whose memories have been surgically divided.",
            kind = "series",
            rating = "TV-MA",
            year = 2022,
            isLive = false,
            progressRatio = 0.45f
        )
        assertEquals("CONTINUE WATCHING", cwCopy.badgeText)
        assertEquals("2022 • TV-MA", cwCopy.yearRatingChip)
        assertTrue(cwCopy.synopsisLine.startsWith("Mark leads"))
    }

    @Test
    fun cardRendererBuildsPhotonAndProxyFallbacksForDonghuaHostsWithoutDoubleWrapping() {
        val lucifer = "https://luciferdonghua.in/wp-content/uploads/2025/05/renegade.webp"
        val luciferFallbacks = TvLauncherCardRenderer.buildArtworkFallbackUrls(
            lucifer,
            "https://streamos.urbandevicecare.co.uk"
        )
        assertEquals(
            listOf(
                lucifer,
                "https://i0.wp.com/luciferdonghua.in/wp-content/uploads/2025/05/renegade.webp",
                "https://streamos.urbandevicecare.co.uk/api/v1/image/proxy?url=https%3A%2F%2Fluciferdonghua.in%2Fwp-content%2Fuploads%2F2025%2F05%2Frenegade.webp"
            ),
            luciferFallbacks
        )

        val ax = "https://animexin.dev/wp-content/uploads/2023/09/Renegade-Immortal-Ascendant-768x1077.jpg"
        assertEquals(
            listOf(
                ax,
                "https://streamos.urbandevicecare.co.uk/api/v1/image/proxy?url=https%3A%2F%2Fanimexin.dev%2Fwp-content%2Fuploads%2F2023%2F09%2FRenegade-Immortal-Ascendant-768x1077.jpg"
            ),
            TvLauncherCardRenderer.buildArtworkFallbackUrls(ax, "https://streamos.urbandevicecare.co.uk")
        )

        val alreadyProxied = "https://streamos.urbandevicecare.co.uk/api/v1/image/proxy?url=https%3A%2F%2Fanimexin.dev%2Fa.jpg"
        assertEquals(
            listOf(alreadyProxied),
            TvLauncherCardRenderer.buildArtworkFallbackUrls(alreadyProxied, "https://streamos.urbandevicecare.co.uk")
        )
    }

    @Test
    fun localizeLauncherCardConvertsUtcSchedulesToDeviceLocalTime() {
        val nowMs = java.time.Instant.parse("2027-01-02T12:00:00Z").toEpochMilli()
        val matchStartMs = java.time.Instant.parse("2027-01-02T18:00:00Z").toEpochMilli()
        val showStartMs = java.time.Instant.parse("2027-01-02T20:30:00Z").toEpochMilli()

        val nairobiTz = java.util.TimeZone.getTimeZone("Africa/Nairobi")
        val nyTz = java.util.TimeZone.getTimeZone("America/New_York")

        val matchCard = TvLauncherManager.LauncherCard(
            id = "sport:epl_1",
            kind = "sports",
            title = "Arsenal vs Chelsea",
            subtitle = "Premier League • Today 18:00 UTC",
            description = "Premier League • Today 18:00 UTC",
            imageUrl = "https://cdn.example.com/match.jpg",
            deepLinkPath = "/sports?autoplay=1&fixtureId=epl_1",
            year = 2027,
            rating = "EPL",
            isLive = false,
            startTimeMs = matchStartMs,
            endTimeMs = matchStartMs + 7_200_000L
        )

        val nairobiMatch = TvLauncherManager.localizeLauncherCard(matchCard, nowMs, nairobiTz, java.util.Locale.US)
        assertTrue("Expected Nairobi local time 9:00 PM, got: ${nairobiMatch.subtitle}", nairobiMatch.subtitle.contains("9:00 PM"))
        assertTrue("Expected no UTC in subtitle, got: ${nairobiMatch.subtitle}", !nairobiMatch.subtitle.contains("UTC"))
        assertTrue("Expected no UTC in description, got: ${nairobiMatch.description}", !nairobiMatch.description.contains("UTC"))

        val nyMatch = TvLauncherManager.localizeLauncherCard(matchCard, nowMs, nyTz, java.util.Locale.US)
        assertTrue("Expected NY local time 1:00 PM, got: ${nyMatch.subtitle}", nyMatch.subtitle.contains("1:00 PM"))

        val showCard = TvLauncherManager.LauncherCard(
            id = "livetv:ch_1",
            kind = "live_tv",
            title = "Severance",
            subtitle = "Sky Atlantic • 20:30 UTC",
            description = "Airing at 20:30 UTC on Sky Atlantic",
            imageUrl = "https://cdn.example.com/tv.jpg",
            deepLinkPath = "/live-tv?autoplay=1&channelId=ch_1",
            year = 2027,
            rating = "UPCOMING TV",
            isLive = false,
            startTimeMs = showStartMs,
            endTimeMs = showStartMs + 3_600_000L
        )

        val nairobiShow = TvLauncherManager.localizeLauncherCard(showCard, nowMs, nairobiTz, java.util.Locale.US)
        assertTrue("Expected Nairobi local time 11:30 PM, got: ${nairobiShow.subtitle}", nairobiShow.subtitle.contains("11:30 PM"))
        assertTrue("Expected no UTC in show description, got: ${nairobiShow.description}", !nairobiShow.description.contains("UTC"))
    }

    @Test
    fun deduplicateLauncherCardsDropsDuplicateTitlesAcrossProviderIds() {
        val myList = TvLauncherManager.LauncherCard(
            id = "viu_series_1",
            kind = "series",
            title = "Solo Leveling",
            subtitle = "Anime • Action",
            description = "Weakest hunter rises.",
            imageUrl = "https://cdn.example.com/solo1.jpg",
            deepLinkPath = "/title/viu_series_1?autoplay=1",
            year = 2024,
            rating = "MY LIST",
            isLive = false
        )
        val tmdbDup = myList.copy(
            id = "tmdb_series_99",
            title = "Solo Leveling (2024)"
        )
        val other = myList.copy(
            id = "tmdb_movie_7",
            kind = "movie",
            title = "Dune: Part Two"
        )

        val deduped = TvLauncherManager.deduplicateLauncherCards(listOf(myList, tmdbDup, other))
        assertEquals(listOf("viu_series_1", "tmdb_movie_7"), deduped.map { it.id })
    }

    @Test
    fun buildFocusedDescriptionNeverReturnsBlankOrAddedPlaceholderAndSchemaVersionsAreBumped() {
        val emptyMetaMovie = TvLauncherManager.LauncherCard(
            id = "m_1",
            kind = "movie",
            title = "Inception",
            subtitle = "",
            description = "",
            imageUrl = "https://cdn.example.com/inc.jpg",
            deepLinkPath = "/title/m_1?autoplay=1",
            year = 2010,
            rating = "PG-13",
            isLive = false
        )
        val desc = TvLauncherManager.buildFocusedDescription(emptyMetaMovie)
        assertTrue("Expected non-blank fallback description, got: '$desc'", desc.isNotBlank())
        assertTrue("Must never emit placeholder 'Added to Play Next'", !desc.contains("Added to Play Next", ignoreCase = true))
        assertEquals("Movie • 2010 • PG-13", desc)

        val richCard = emptyMetaMovie.copy(subtitle = "Sci-Fi • Thriller", description = "A thief steals corporate secrets through dream-sharing.")
        assertEquals("Sci-Fi • Thriller — A thief steals corporate secrets through dream-sharing.", TvLauncherManager.buildFocusedDescription(richCard))

        assertTrue(TvLauncherManager.CARD_RENDER_SCHEMA_VERSION >= 7)
        assertEquals("card_v5_", TvLauncherCardRenderer.CACHE_KEY_PREFIX)
    }
}
